import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Mock } from "vitest";
import { ApiError } from "@/lib/api-client/custom-fetch";
import type {
  EmployeeRules,
  ExcessEntry,
  ExcessHistoryItem,
  NotIncludedEmployee,
  PayCycle,
  PayrollIssue,
  PeriodEmployee,
  ProductionBankCheck,
  ProductionBatchDetail,
  ProductionCyclesSummary,
  ProductionHoldRow,
  ProductionMovedOut,
  ProductionNewJoinerPageRow,
  ProductionNewJoiners,
  ProductionNotIncludedRow,
  ProductionPageCounts,
  ProductionPaymentBatch,
  ProductionPayrollItem,
  ProductionPeriodPagesStatus,
  ProductionPeriodStatus,
  ProductionPeriods,
  ProductionSkipCheck,
  ProductionSkippedRow,
  ProductionWeekStatus,
  SalarySlipItem,
} from "@/lib/api-client/custom-hooks";
import {
  TODAY,
  WEEK,
  WEEKLY_PEOPLE,
  WEEKLY_RULES,
  WEEKLY_SLIPS,
  ASHA_ISSUES,
  cyclesOf,
  excessPeriodOf,
  issuesResponse,
  notIncludedOf,
  periodsOf,
  productionPayslipsOf,
  rulesResponse,
  skipCheckOf,
  statementOf,
} from "./fixtures";
import ProductionCyclePage from "./ProductionCyclePage";

// Shared by the render tests of the Production Payroll pages: a fake server behind `customFetch`, a page mounted at a
// real address, and the small DOM helpers the other render tests of the repo use. (The `vi.mock` calls stay in each test
// file: vitest only hoists them there.)

/** What a test may set of the period's status: any field, and only the `can` / `counts` keys it cares about (the Weekly
 *  page's week since 2026-12-04: no Confirm; This Period split by pay category). */
export type WorkflowOver = Omit<
  Partial<
    ProductionPeriodPagesStatus &
      Pick<ProductionWeekStatus, "categories" | "stampChanges" | "unassignedBlocked" | "history" | "consolidatedClose">
  >,
  "can" | "counts"
> & {
  can?: Partial<ProductionPeriodPagesStatus["can"]>;
  counts?: Partial<ProductionPeriodPagesStatus["counts"]>;
};

/** The sub-pages' lists (2026-12-03): nobody on any of them unless a test puts someone there. */
export type PageRows = {
  hold: ProductionHoldRow[];
  newJoiners: ProductionNewJoinerPageRow[];
  skipped: ProductionSkippedRow[];
  notIncluded: ProductionNotIncludedRow[];
};

export type World = {
  cycles: ProductionCyclesSummary;
  /** The roster of the Weekly cycle; a person's payslip belongs to WEEK, so any other period has none yet. */
  people: PeriodEmployee[];
  issues: PayrollIssue[];
  rules: EmployeeRules[];
  slips: SalarySlipItem[];
  settings: Record<string, unknown>;
  /** What /api/pf-esi-settings answers (the PF / ESI rules the Generate dialog and the Rules view count). */
  pfEsi: Record<string, unknown>;
  departments: { id: number; name: string }[];
  skipCheck: ProductionSkipCheck;
  /** The week's workflow answer (Generate -> Finalize (Payroll Done) -> Mark as Paid, no Confirm since 2026-12-04):
   *  derived from the payrolls of the period unless set; `can` and `counts` are merged over the derived ones. */
  workflow: WorkflowOver | null;
  /** The Hold / New Joiners / Skipped / Not Included pages' rows (2026-12-03). */
  pages: PageRows;
  /** Employees whose salary is held (out of This Period's list and counts). */
  held: number[];
  /** The period's payment batches (one per Mark as Paid), newest first; a batch's detail and bank check. */
  batches: ProductionPaymentBatch[];
  batchDetail: Partial<ProductionBatchDetail> | null;
  bankCheck: Partial<ProductionBankCheck> | null;
  /** The period's New Joiners (nobody by default) and the cycle's Moved out list (nobody by default). */
  newJoiners: Partial<ProductionNewJoiners> | null;
  movedOut: Partial<ProductionMovedOut> | null;
  /** What the server says today is (YYYY-MM-DD): a period ends once its last day is not after it. */
  today: string;
  /** The Excess tab (2026-11-20): every active entry (each names its period), the history, and the login's edit right. */
  excess: ExcessEntry[];
  excessHistory: ExcessHistoryItem[];
  excessCanEdit: boolean;
  /** Not included: the server's list (built from the roster unless set). */
  notIncluded: NotIncludedEmployee[] | null;
  /** Paths (without the query) that fail with this HTTP status. */
  failing: Map<string, number>;
  /** Answers for this path only once the returned function is called (a request that is still on its way). */
  hold: (path: string) => () => void;
  /** Every request made, as it was asked ("/api/payroll/production/issues?cycle=weekly&..."), and every body written. */
  requests: () => string[];
  writes: { method: string; url: string; body: Record<string, unknown> }[];
  /** Requests nobody planned for: a test that sees one has found a page asking for something it should not. */
  unexpected: string[];
};

export const apiError = (status: number, body: unknown = null): ApiError =>
  new ApiError(new Response(null, { status, statusText: String(status) }), body, { method: "GET", url: "/x" });

const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** The Monday-to-Sunday week holding a day (the Weekly cycle with Monday weeks). */
function weekHolding(date: string): { periodStart: string; periodEnd: string } {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  const start = d.toISOString().slice(0, 10);
  d.setUTCDate(d.getUTCDate() + 6);
  return { periodStart: start, periodEnd: d.toISOString().slice(0, 10) };
}

const payrollsOf = (people: PeriodEmployee[]): ProductionPayrollItem[] =>
  people.flatMap((p) => (p.payroll ? [p.payroll as ProductionPayrollItem] : []));

/** A payment batch of the Weekly WEEK (one per Mark as Paid). */
export const batchOf = (over: Partial<ProductionPaymentBatch> = {}): ProductionPaymentBatch => ({
  id: 70,
  code: `PPB-W-2026-02-${String(over.seq ?? 1).padStart(3, "0")}`,
  cycle: "weekly",
  periodStart: "2026-02-02",
  periodEnd: "2026-02-08",
  periodLabel: "2 Feb – 8 Feb 2026",
  month: 2,
  year: 2026,
  seq: 1,
  createdAt: "2026-02-11T10:00:00+05:30",
  createdBy: "Priya",
  paidOn: "2026-02-11",
  employeeCount: 1,
  totalNet: 3000,
  bankExports: 0,
  lastBankExportAt: null,
  ...over,
});

/** The week's status as the server answers it: derived from the period's payrolls, the test's own fields over it. Every
 *  worker of the fixtures is a Weekly worker unless a test sets `categories`. */
function workflowOf(
  world: World,
  period: { periodStart: string; periodEnd: string },
  regular: ProductionPayrollItem[],
): ProductionPeriodPagesStatus & Omit<ProductionWeekStatus, keyof ProductionPeriodPagesStatus> {
  const rows = regular.filter((p) => p.periodStart === period.periodStart && p.periodEnd === period.periodEnd);
  const over = world.workflow ?? {};
  const locked = !!over.locked;
  const frozen = over.frozen ?? locked;
  const net = rows.reduce((sum, r) => sum + r.finalSalary, 0);
  const none = { generated: 0, inPayroll: 0, net: 0, paid: 0 };
  const base: ProductionPeriodPagesStatus & Omit<ProductionWeekStatus, keyof ProductionPeriodPagesStatus> = {
    cycle: "weekly",
    label: "Weekly",
    ...period,
    periodLabel: period.periodStart,
    state: rows.length ? "generated" : "not_generated",
    stateLabel: rows.length ? "Generated" : "Not generated",
    locked: false,
    confirmed: false,
    frozen: false,
    confirmedAt: null,
    confirmedBy: null,
    confirmSnapshot: null,
    periodEnded: period.periodEnd <= world.today,
    finalizedAt: null,
    finalizedBy: null,
    paidAt: null,
    paidBy: null,
    paidOn: null,
    daysToPay: null,
    firstGeneratedAt: rows.length ? "2026-02-09T10:00:00+05:30" : null,
    lastComputedAt: rows.length ? "2026-02-09T10:00:00+05:30" : null,
    counts: {
      generated: rows.length,
      inPayroll: rows.length,
      notCleared: rows.filter((r) => r.status !== "paid").length,
      parked: 0,
      newJoiners: 0,
      movedIn: 0,
      addedToPayroll: 0,
      paid: 0,
      notPaid: rows.length,
      mainNet: rows.reduce((sum, r) => sum + r.finalSalary, 0),
      onHold: world.held.length,
      missedPayroll: 0,
    },
    snapshot: null,
    confirmBlockers: [],
    finalizeBlockers: [],
    batches: [],
    wholeCompany: true,
    history: false,
    consolidatedClose: false,
    categories: {
      weekly: { label: "Weekly", generated: rows.length, inPayroll: rows.length, net, paid: 0, paidOn: "weekly" },
      biweekly: { label: "BiWeekly", ...none, paidOn: "biweekly" },
      monthly: { label: "Monthly", ...none, paidOn: "monthly" },
      unassigned: { label: "No pay category", ...none, paidOn: null },
    },
    stampChanges: [],
    unassignedBlocked: false,
    can: {
      confirm: false,
      unconfirm: false,
      finalize: rows.length > 0 && !locked,
      markPaid: false,
      addToPayroll: !frozen,
      hold: !frozen,
      unhold: !frozen,
      adjust: !frozen,
      markCleared: !frozen,
      generate: !frozen,
      unlock: false,
      moveToMissed: locked,
      batches: true,
    },
  };
  return copy({
    ...base,
    ...over,
    frozen,
    can: { ...base.can, ...(over.can ?? {}) },
    counts: { ...base.counts, ...(over.counts ?? {}) },
    batches: world.batches,
  } as typeof base);
}

/** The Weekly cycle of February 2026, behind `fetchMock`. Everything a test changes is a field of the returned world. */
export function installWorld(fetchMock: Mock, over: Partial<World> = {}): World {
  const held = new Map<string, Promise<void>>();
  const requested: string[] = [];
  const world: World = {
    cycles: cyclesOf(),
    people: copy(WEEKLY_PEOPLE),
    issues: copy(ASHA_ISSUES),
    rules: copy(WEEKLY_RULES),
    slips: copy(WEEKLY_SLIPS),
    settings: {
      companyName: "UK Textiles Ltd",
      prodAttendanceMode: "strict",
      prodLateDetectionEnabled: true,
      prodLateFreeAllowance: 2,
      prodLateDeductionSlabs: [{ fromLates: 3, deductionShifts: 0.5 }],
      prodCycles: {
        weekly: {
          weekStart: "monday",
          anchorDate: null,
          lateFreeAllowance: 2,
          lateSlabs: [{ fromLates: 3, deductionShifts: 0.5 }],
          ownLateRules: false,
        },
      },
    },
    pfEsi: {
      scope: { branchId: null, branchName: null, isOverride: false },
      canEdit: true,
      staff: { pfRules: [], esiRules: [] },
      production: {
        pfRules: [{ id: "p1", label: "Below 25,000", basis: "total", minAmount: 0, maxAmount: 25000, ratePercent: 12 }],
        esiRules: [],
      },
      branches: [],
    },
    departments: [
      { id: 4, name: "Weaving" },
      { id: 5, name: "Stitching" },
    ],
    skipCheck: skipCheckOf(),
    workflow: null,
    pages: { hold: [], newJoiners: [], skipped: [], notIncluded: [] },
    held: [],
    batches: [],
    batchDetail: null,
    bankCheck: null,
    newJoiners: null,
    movedOut: null,
    today: TODAY,
    excess: [],
    excessHistory: [],
    excessCanEdit: true,
    notIncluded: null,
    failing: new Map(),
    hold: (path) => {
      let release = () => {};
      held.set(
        path,
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      return release;
    },
    requests: () => [...requested],
    writes: [],
    unexpected: [],
    ...over,
  };

  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, options?: RequestInit) => {
    requested.push(url);
    const [path, query = ""] = url.split("?");
    const qs = new URLSearchParams(query);
    const method = (options?.method ?? "GET").toUpperCase();
    const gate = held.get(path);
    if (gate) await gate;
    const failure = world.failing.get(path);
    if (failure) throw apiError(failure);

    const period = {
      periodStart: qs.get("periodStart") ?? WEEK.periodStart,
      periodEnd: qs.get("periodEnd") ?? WEEK.periodEnd,
    };
    const inPeriod = (p: ProductionPayrollItem) =>
      p.periodStart === period.periodStart && p.periodEnd === period.periodEnd;
    const payrolls = payrollsOf(world.people);
    // This Period: the regular payroll only (held workers are on the Hold page, 2026-12-03)
    const regular = payrolls.filter((p) => !world.held.includes(p.employeeId));

    // ── the Excess tab's writes (2026-11-20): refused while the period is finalized ──
    if (path.startsWith("/api/production-payroll-excess/") && method !== "GET") {
      const body = JSON.parse(String(options?.body ?? "{}")) as Record<string, unknown>;
      world.writes.push({ method, url, body });
      if (world.workflow?.locked) {
        throw apiError(409, {
          error: "Weekly 2 Feb - 8 Feb 2026 is finalized (Payroll Done): no excess or detection can be changed.",
        });
      }
      return excessWrite(world, method, path, body);
    }

    if (method === "PATCH") {
      // a production payroll is changed on its own route (Production Payroll rights, 2026-11-16)
      const m = /^\/api\/payroll(?:\/production)?\/(\d+)$/.exec(path);
      const target = m ? payrolls.find((p) => p.id === Number(m[1])) : undefined;
      if (!target) {
        world.unexpected.push(`${method} ${url}`);
        throw apiError(404);
      }
      const body = JSON.parse(String(options?.body ?? "{}")) as Record<string, unknown>;
      world.writes.push({ method, url, body });
      Object.assign(target, body);
      target.finalSalary = target.grossSalary + target.bonus - target.deductions;
      return copy(target);
    }

    if (method === "POST") {
      // the week's buttons (no Confirm since 2026-12-04: period-confirm is never asked for): Finalize (Payroll Done),
      // Mark as Paid, Unlock, Add to payroll, Hold
      const body = JSON.parse(String(options?.body ?? "{}")) as Record<string, unknown>;
      world.writes.push({ method, url, body });
      if (path === "/api/payroll/production/period-finalize") {
        world.workflow = {
          ...(world.workflow ?? {}),
          state: "finalized",
          locked: true,
          frozen: true,
          finalizedAt: "2026-02-10T10:00:00+05:30",
          finalizedBy: "HR",
          can: { ...(world.workflow?.can ?? {}), finalize: false, markPaid: true, unlock: true },
        };
        return workflowOf(world, period, regular);
      }
      if (path === "/api/payroll/production/period-paid") {
        const seq = world.batches.length + 1;
        const batch = batchOf({ id: 69 + seq, seq, paidOn: String(body.paidOn) });
        world.batches = [batch, ...world.batches];
        world.workflow = {
          ...(world.workflow ?? {}),
          state: "paid",
          locked: true,
          frozen: true,
          paidAt: "2026-02-11T10:00:00+05:30",
          paidOn: String(body.paidOn),
          paidBy: "HR",
          can: { ...(world.workflow?.can ?? {}), markPaid: false, unlock: false },
        };
        return { ...workflowOf(world, period, regular), workersPaid: 1, batch };
      }
      if (path === "/api/payroll/production/period-unlock") {
        world.workflow = {
          ...(world.workflow ?? {}),
          state: "generated",
          locked: false,
          frozen: false,
          finalizedAt: null,
          finalizedBy: null,
          unlockBlocked: null,
          can: { ...(world.workflow?.can ?? {}), finalize: true, markPaid: false, unlock: false },
        };
        return workflowOf(world, period, regular);
      }
      if (path === "/api/payroll/production/hold-workers") {
        const ids = (body.employeeIds as number[] | undefined) ?? [];
        world.held = body.hold ? [...new Set([...world.held, ...ids])] : world.held.filter((id) => !ids.includes(id));
        if (!body.hold) world.pages.hold = world.pages.hold.filter((r) => !ids.includes(r.employeeId));
        return {
          cycle: body.cycle,
          periodStart: body.periodStart,
          periodEnd: body.periodEnd,
          hold: body.hold,
          employees: ids.length,
          rowsChanged: ids.length,
          keptFrozen: 0,
          refused: [],
        };
      }
      if (path === "/api/payroll/production/add-workers") {
        const ids = (body.employeeIds as number[] | undefined) ?? [];
        const added = world.pages.newJoiners.filter((r) => ids.includes(r.employeeId));
        world.pages.newJoiners = world.pages.newJoiners.filter((r) => !ids.includes(r.employeeId));
        return {
          cycle: body.cycle,
          periodStart: body.periodStart,
          periodEnd: body.periodEnd,
          added: added.map((r) => ({ employeeId: r.employeeId, employeeCode: r.code, name: r.name })),
          payrollIds: added.flatMap((r) => (r.payroll ? [r.payroll.id] : [])),
          refused: [],
        };
      }
      if (path === "/api/missed-payroll/move") {
        const ids = (body.employeeIds as number[] | undefined) ?? [];
        const everyone = [
          ...world.pages.hold,
          ...world.pages.newJoiners,
          ...world.pages.skipped,
          ...world.pages.notIncluded,
        ];
        const moved = ids.flatMap((id) => {
          const row = everyone.find((r) => r.employeeId === id);
          return row
            ? [{ employeeId: id, employeeCode: row.code, name: row.name, entryId: 900 + id, month: 2, year: 2026 }]
            : [];
        });
        return {
          cycle: body.cycle,
          periodStart: body.periodStart,
          periodEnd: body.periodEnd,
          month: 2,
          year: 2026,
          moved,
          skipped: [],
        };
      }
      if (path === "/api/payroll/production/new-joiners/add") {
        const waiting = world.newJoiners?.waiting ?? [];
        const ids = body.all ? waiting.map((r) => r.id) : ((body.payrollIds as number[] | undefined) ?? []);
        const moved = waiting.filter((r) => ids.includes(r.id)).map((r) => ({ ...r, parked: false }));
        world.newJoiners = {
          ...(world.newJoiners ?? {}),
          waiting: waiting.filter((r) => !ids.includes(r.id)),
          added: [...(world.newJoiners?.added ?? []), ...moved],
        };
        return { added: moved.length, payrollIds: moved.map((r) => r.id) };
      }
      world.unexpected.push(`${method} ${url}`);
      throw apiError(404);
    }

    switch (path) {
      case "/api/payroll/production/cycles":
        return copy(world.cycles);
      case "/api/payroll/production/periods": {
        const roster = world.people.length;
        const list: ProductionPeriods = periodsOf((qs.get("cycle") ?? "weekly") as PayCycle, roster);
        const around = qs.get("around");
        if (around) {
          const holding = weekHolding(around);
          if (!list.periods.some((p) => p.periodStart === holding.periodStart)) {
            list.periods.push({
              ...holding,
              periodEnded: holding.periodEnd <= world.today,
              isNext: false,
              generated: 0,
              paid: 0,
            });
            list.periods.sort((a, b) => b.periodStart.localeCompare(a.periodStart));
          }
        }
        return copy(list);
      }
      case "/api/payroll/production/period-status": {
        const employees = world.people.map((p) => {
          const own = p.payroll && inPeriod(p.payroll as ProductionPayrollItem) ? p.payroll : null;
          return { ...p, payroll: own, blockedReason: own ? null : p.blockedReason };
        });
        const counts = { generated: 0, paid: 0, ready: 0, blocked: 0 };
        for (const e of employees) {
          if (e.payroll) counts[e.payroll.status === "paid" ? "paid" : "generated"] += 1;
          else counts[e.blockedReason ? "blocked" : "ready"] += 1;
        }
        const status: ProductionPeriodStatus = {
          cycle: (qs.get("cycle") ?? "weekly") as PayCycle,
          label: "Weekly",
          ...period,
          periodEnded: period.periodEnd <= world.today,
          counts,
          employees,
        };
        return copy(status);
      }
      case "/api/payroll/production": {
        // (2026-12-04) ?category= keeps the rows stamped with that pay category (no stamp reads as Weekly)
        const category = qs.get("category");
        return copy(
          regular.filter(
            (p) =>
              (qs.get("periodStart") ? inPeriod(p) : true) && (!category || (p.payCategory ?? "weekly") === category),
          ),
        );
      }
      case "/api/payroll/production/issues": {
        const ids = new Set(payrolls.filter(inPeriod).map((p) => p.id));
        const issues = world.issues.filter((i) => i.payrollId !== null && ids.has(i.payrollId));
        return copy(issuesResponse(issues, ids.size, period));
      }
      case "/api/payroll/production/rules":
        return copy(rulesResponse(world.rules, period));
      case "/api/payroll/production/salary-statement":
        return copy(statementOf(payrolls.filter(inPeriod), period));
      case "/api/payroll/production/skip-check":
        return copy(world.skipCheck);
      case "/api/payroll/production/period-workflow":
        return workflowOf(world, period, regular);
      case "/api/payroll/production/period-pages/counts": {
        const generated = payrolls.some(inPeriod);
        const rows = regular.filter(inPeriod);
        const counts: ProductionPageCounts = {
          cycle: (qs.get("cycle") ?? "weekly") as PayCycle,
          ...period,
          state: world.workflow?.state ?? (generated ? "generated" : "not_generated"),
          generated,
          finalized: !!world.workflow?.locked,
          confirmed: !!world.workflow?.confirmed,
          frozen: !!(world.workflow?.frozen ?? world.workflow?.locked),
          thisPeriod: rows.length,
          thisPeriodNet: rows.reduce((sum, r) => sum + r.finalSalary, 0),
          hold: world.pages.hold.length,
          newJoiners: world.pages.newJoiners.length,
          skipped: world.pages.skipped.length,
          notIncluded: world.pages.notIncluded.length,
          notIncludedRelevant: world.pages.notIncluded.filter((r) => r.relevant).length,
        };
        return copy(counts);
      }
      case "/api/payroll/production/period-pages/hold":
      case "/api/payroll/production/period-pages/new-joiners":
      case "/api/payroll/production/period-pages/skipped":
      case "/api/payroll/production/period-pages/not-included": {
        const page = path.slice(path.lastIndexOf("/") + 1);
        const rows: { payroll: { net: number | null } | null }[] =
          page === "hold"
            ? world.pages.hold
            : page === "new-joiners"
              ? world.pages.newJoiners
              : page === "skipped"
                ? world.pages.skipped
                : world.pages.notIncluded;
        const generated = payrolls.some(inPeriod);
        return copy({
          page: page.replace("-", "_"),
          cycle: (qs.get("cycle") ?? "weekly") as PayCycle,
          ...period,
          periodLabel: "2 Feb – 8 Feb 2026",
          label: "Weekly 2 Feb – 8 Feb 2026",
          missedMonth: 2,
          missedYear: 2026,
          state: world.workflow?.state ?? (generated ? "generated" : "not_generated"),
          finalized: !!world.workflow?.locked,
          confirmed: !!world.workflow?.confirmed,
          frozen: !!(world.workflow?.frozen ?? world.workflow?.locked),
          count: rows.length,
          rows,
          netTotal: rows.reduce((sum, r) => sum + (r.payroll?.net ?? 0), 0),
          addedCount: 0,
          generated,
          relevantCount: world.pages.notIncluded.filter((r) => r.relevant).length,
        });
      }
      case "/api/payroll/production/batch": {
        const batch = world.batches.find((b) => b.id === Number(qs.get("id")));
        if (!batch) throw apiError(404, { error: "That payment batch is not in your list." });
        return copy({ ...batch, rows: [], exports: [], ...(world.batchDetail ?? {}) });
      }
      case "/api/payroll/production/batch/bank-check": {
        const batch = world.batches.find((b) => b.id === Number(qs.get("id")));
        if (!batch) throw apiError(404, { error: "That payment batch is not in your list." });
        return copy({
          included: [{ employeeId: 1, payrollId: 11, code: "PC-W1", name: "Asha Worker", amount: 3000 }],
          total: 3000,
          leftOut: [],
          batch,
          ...(world.bankCheck ?? {}),
        });
      }
      case "/api/payroll/production/new-joiners":
        return copy({
          cycle: (qs.get("cycle") ?? "weekly") as PayCycle,
          ...period,
          locked: false,
          canAdd: true,
          waiting: [],
          added: [],
          waitingNet: 0,
          ...(world.newJoiners ?? {}),
        } satisfies ProductionNewJoiners);
      case "/api/payroll/production/moved-out":
        return copy({
          cycle: (qs.get("cycle") ?? "weekly") as PayCycle,
          label: "Weekly",
          visibleGenerations: 2,
          includeOlder: qs.get("older") === "1",
          olderCount: 0,
          moves: [],
          ...(world.movedOut ?? {}),
        } satisfies ProductionMovedOut);
      case "/api/production-payroll-excess/period":
        return copy(
          excessPeriodOf(world.people, world.excess, period, {
            locked: !!world.workflow?.locked,
            canEdit: world.excessCanEdit,
          }),
        );
      case "/api/production-payroll-excess/history": {
        const items = world.excessHistory.filter(
          (i) =>
            (!qs.get("periodStart") ||
              (i.periodStart === qs.get("periodStart") && i.periodEnd === qs.get("periodEnd"))) &&
            (!qs.get("kind") || i.kind === qs.get("kind")) &&
            (!qs.get("action") || i.action === qs.get("action")),
        );
        return copy({ items, total: items.length, page: 1, pageSize: Number(qs.get("pageSize") ?? 50) });
      }
      case "/api/payslips/production":
        return copy(
          productionPayslipsOf(world.people, period, {
            locked: !!world.workflow?.locked,
            slips: world.slips,
            excess: world.excess,
          }),
        );
      case "/api/payroll/production/not-included": {
        const answer = notIncludedOf(world.people, period);
        if (world.notIncluded) answer.employees = world.notIncluded;
        return copy(answer);
      }
      // Rules -> Automatic generation (the shared section, read as it is)
      case "/api/payroll/auto-generation":
        return copy({
          enabled: false,
          productionEnabled: false,
          production: [],
          runAt: "23:30",
          timezone: "Asia/Kolkata",
          updatedAt: null,
          updatedBy: null,
          lastRunAt: null,
          lastSuccessAt: null,
          nextRunAt: null,
          months: [],
          runNowMonths: [],
          running: false,
          lastRun: null,
          canEdit: true,
        });
      case "/api/payroll/auto-generation/runs":
        return copy({ items: [], total: 0, page: 1, pageSize: Number(qs.get("pageSize") ?? 10) });
      case "/api/payroll-settings":
        return copy(world.settings);
      case "/api/pf-esi-settings":
        return copy(world.pfEsi);
      case "/api/departments":
        return copy(world.departments);
      case "/api/branches":
        // the statement's Branch select reads it; one branch means there is nothing to choose, so it stays out of the way
        return [{ id: 1, name: "Head Office" }];
      case "/api/salary-slips": {
        const month = Number(qs.get("month"));
        const year = Number(qs.get("year"));
        const cycle = qs.get("payCycle");
        return copy(
          world.slips.filter(
            (s) => s.month === month && s.year === year && (!cycle || (s.payCycle as string | null) === cycle),
          ),
        );
      }
      default:
        world.unexpected.push(`${method} ${url}`);
        throw new Error(`unexpected request ${method} ${url}`);
    }
  });
  return world;
}

/**
 * The fake server's side of an Excess change: add (several employees, the ones without a rate refused), change the amount,
 * remove; each logged in the history and applied to the period's payroll at once (bonus and NET), as the server does.
 */
function excessWrite(world: World, method: string, path: string, body: Record<string, unknown>) {
  const signed = (kind: string, amount: number) => (kind === "detection" ? -amount : amount);
  const payrollOf = (employeeId: number, entry: Pick<ExcessEntry, "periodStart" | "periodEnd">) => {
    const run = world.people.find((p) => p.employeeId === employeeId)?.payroll as ProductionPayrollItem | undefined;
    return run && run.periodStart === entry.periodStart && run.periodEnd === entry.periodEnd ? run : undefined;
  };
  const apply = (run: ProductionPayrollItem | undefined, delta: number) => {
    if (!run) return false;
    run.bonus += delta;
    run.finalSalary = run.grossSalary + run.bonus - run.deductions;
    return true;
  };
  const log = (
    entry: ExcessEntry,
    action: ExcessHistoryItem["action"],
    before: number | null,
    after: number | null,
  ) => {
    const who = world.people.find((p) => p.employeeId === entry.employeeId);
    world.excessHistory.unshift({
      id: world.excessHistory.length + 1,
      entryId: entry.id,
      employeeId: entry.employeeId,
      code: who?.employeeCode ?? "",
      name: who?.name ?? "",
      department: who?.departmentName ?? null,
      cycle: entry.cycle,
      periodStart: entry.periodStart,
      periodEnd: entry.periodEnd,
      kind: entry.kind,
      action,
      source: entry.source,
      previousAmount: before,
      newAmount: after,
      remark: String(body.remark ?? ""),
      by: "HR",
      at: "2026-02-10T09:00:00+05:30",
      payrollNetBefore: null,
      payrollNetAfter: null,
    });
  };

  if (method === "POST" && path === "/api/production-payroll-excess/entries") {
    const ids = (body.employeeIds as number[] | undefined) ?? [];
    const created: ExcessEntry[] = [];
    const refused: { employeeId: number; code: string; name: string; reason: string }[] = [];
    let payrollUpdated = 0;
    for (const id of ids) {
      const who = world.people.find((p) => p.employeeId === id);
      if (!who || who.salaryPerShift === null) {
        refused.push({
          employeeId: id,
          code: who?.employeeCode ?? "",
          name: who?.name ?? "",
          reason: "No salary per shift on the profile",
        });
        continue;
      }
      const entry: ExcessEntry = {
        id: 500 + world.excess.length + world.excessHistory.length,
        employeeId: id,
        kind: body.kind as ExcessEntry["kind"],
        amount: Number(body.amount),
        remark: String(body.remark),
        source: ids.length > 1 ? "bulk" : "manual",
        createdBy: "HR",
        createdAt: "2026-02-10T09:00:00+05:30",
        updatedBy: "HR",
        updatedAt: "2026-02-10T09:00:00+05:30",
        cycle: body.cycle as PayCycle,
        periodStart: String(body.periodStart),
        periodEnd: String(body.periodEnd),
      };
      world.excess.push(entry);
      created.push(entry);
      log(entry, "added", null, entry.amount);
      if (apply(payrollOf(id, entry), signed(entry.kind, entry.amount))) payrollUpdated += 1;
    }
    return copy({ created, refused, payrollUpdated });
  }
  const patch = /^\/api\/production-payroll-excess\/entries\/(\d+)$/.exec(path);
  if (method === "PATCH" && patch) {
    const entry = world.excess.find((e) => e.id === Number(patch[1]));
    if (!entry) throw apiError(404, { error: "This entry is gone." });
    const before = entry.amount;
    entry.amount = Number(body.amount);
    entry.updatedAt = "2026-02-10T10:00:00+05:30";
    log(entry, "changed", before, entry.amount);
    const updated = apply(payrollOf(entry.employeeId, entry), signed(entry.kind, entry.amount - before));
    return copy({ entry, payrollUpdated: updated });
  }
  if (method === "POST" && path === "/api/production-payroll-excess/remove") {
    const ids = (body.entryIds as number[] | undefined) ?? [];
    let payrollUpdated = 0;
    for (const id of ids) {
      const entry = world.excess.find((e) => e.id === id);
      if (!entry) continue;
      world.excess = world.excess.filter((e) => e.id !== id);
      log(entry, "removed", entry.amount, null);
      if (apply(payrollOf(entry.employeeId, entry), -signed(entry.kind, entry.amount))) payrollUpdated += 1;
    }
    return copy({ removed: ids.length, payrollUpdated });
  }
  world.unexpected.push(`${method} ${path}`);
  throw apiError(404);
}

let root: Root | null = null;
let host: HTMLElement | null = null;

/** Opens `url` (the address bar, and the history state a list page would have left) and renders one cycle's page. */
export function mountPage(url: string, cycle: PayCycle = "weekly", state: unknown = null) {
  window.history.replaceState(state, "", url);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0, staleTime: Infinity, gcTime: Infinity } },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(createElement(QueryClientProvider, { client }, createElement(ProductionCyclePage, { cycle }))),
  );
  return { client, host };
}

export function unmountPage() {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = "";
  root = null;
  host = null;
  window.history.replaceState(null, "", "/");
}

// ── DOM helpers ───────────────────────────────────────────────────────────────

export const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
export const all = (id: string) => [...document.body.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
export const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
export const must = (id: string): HTMLElement => {
  const el = q(id);
  if (!el) throw new Error(`no [data-testid="${id}"]; the page shows: ${text(document.body).slice(0, 400)}`);
  return el;
};
export const click = (el: Element | null | undefined) =>
  act(() => el!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
export const press = (el: Element, key: string) =>
  act(() => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
export const typeInto = (input: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
export const choose = (select: HTMLSelectElement, value: string) =>
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
export const settle = (ms = 0) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/** Keeps the page turning (inside act) until `check` holds. */
export async function waitFor(check: () => boolean, what: string, timeoutMs = 4000) {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs)
      throw new Error(`timed out waiting for ${what}: ${text(document.body).slice(0, 300)}`);
    await settle(8);
  }
}

/** A tab of the page (the tab row draws each label twice, so the role is the handle). */
export const tab = (name: string): HTMLElement =>
  [...document.body.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => text(t).startsWith(name))!;

export const here = () => `${window.location.pathname}${window.location.search}`;
export const params = () => Object.fromEntries(new URLSearchParams(window.location.search));

export function installBrowserStubs() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
}
