import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi, type Mock } from "vitest";
import { ApiError } from "@/lib/api-client/custom-fetch";
import type {
  BalanceDetail,
  BalanceListRow,
  BirthdayCompEntitlement,
  BirthdayCompPortion,
  BirthdayCompUse,
  CompensationClaim,
  CompensationCreditRow,
  CompensationReport,
  CompensationSettings,
  CompensationWindow,
  HolidayWorkEligibleResponse,
  HolidayWorkEnabled,
  HolidayWorkMonthDay,
  LedgerRow,
  OvertimeConfig,
  OvertimeRow,
  PlacementCalendar,
} from "@/lib/api-client/custom-hooks";
import Compensation from "../Compensation";
import {
  BALANCES,
  BIRTHDAY_USES,
  BRANCHES,
  CLAIMS,
  CONFIG,
  CREDITS,
  CTC_ROWS,
  DEPARTMENTS,
  ELIGIBLE_FIRST_SUNDAY,
  ELIGIBLE_SUNDAY,
  ELIGIBLE_WEEKDAY,
  LEDGER,
  LEDGERS,
  MONTH_DAYS,
  OT_CONFIG,
  OT_ROWS,
  SUNDAY,
  TODAY,
  WINDOWS,
  birthdaysOf,
  compUse,
  malaEntitlement,
  placementCalendar,
  placementSource,
  reportOf,
} from "./fixtures";

// Shared by the render tests of the Compensation page: a fake server behind `customFetch`, the page mounted at a real
// address, and the small DOM helpers the other render tests of the repo use. (The `vi.mock` calls stay in each test file:
// vitest only hoists them there.) The clock is October 14, 2026 (see `freezeClock`).

export type Call = { method: string; url: string; body: Record<string, unknown> };

export type World = {
  settings: { companyName: string; compensationFeatureEnabled: boolean };
  config: CompensationSettings;
  ot: OvertimeRow[];
  otConfig: OvertimeConfig;
  windows: CompensationWindow[];
  windowsEnabled: boolean;
  /** The claims of every kind (GET /claims lists them, GET /holiday-work the Sunday / holiday ones). */
  claims: CompensationClaim[];
  /** The switches (and, from a newer server, `raiseProblem`: why HR cannot raise) every holiday-work answer carries. */
  holidayEnabled: HolidayWorkEnabled;
  eligible: Record<string, HolidayWorkEligibleResponse>;
  /** The Raise strip: the Sundays and holidays of a month, by "YYYY-MM". */
  monthDays: Record<string, HolidayWorkMonthDay[]>;
  balances: BalanceListRow[];
  ledgers: Record<number, BalanceDetail>;
  /** Every credit and debit (Credits). */
  ledger: LedgerRow[];
  credits: CompensationCreditRow[];
  birthdayEnabled: boolean;
  /** Birthday Compensation of each employee (GET /birthday-compensation?employeeId=), by employee id. */
  birthdayComp: Record<number, BirthdayCompEntitlement>;
  /** Every Birthday Compensation use (GET /birthday-compensation/uses: the Applied and Redeemed tabs, 2026-12-02). */
  birthdayUses: BirthdayCompUse[];
  /** The calendar of compensation days on a chosen date (GET /placements/calendar?employeeId=&month=&source=). */
  placement: (qs: URLSearchParams) => PlacementCalendar;
  /** One employee's OT items (GET /compensation/ot/balance?employeeId=, 2026-11-30): read from `ot` by default. */
  otBalance: (employeeId: number) => Record<string, unknown>;
  report: (qs: URLSearchParams) => CompensationReport;
  departments: { id: number; name: string }[];
  branches: { id: number; name: string }[];
  /** Answers for a request, in place of the default: `method path` -> what to return (or throw). */
  on: Map<string, (call: Call, qs: URLSearchParams) => unknown>;
  /** Paths (without the query) that fail with this HTTP status. */
  failing: Map<string, { status: number; body?: unknown }>;
  /** Answers for this path only once the returned function is called (a request that is still on its way). */
  hold: (path: string) => () => void;
  /** Every request made, as it was asked. */
  requests: () => string[];
  /** Every change sent. */
  writes: Call[];
  /** Requests nobody planned for: a test that sees one has found a page asking for something it should not. */
  unexpected: string[];
};

export const apiError = (status: number, body: unknown = null): ApiError =>
  new ApiError(new Response(null, { status, statusText: String(status) }), body, { method: "GET", url: "/x" });

const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** One page of a list (`page` / `pageSize` of the request, 25 by default), under the list's own key names. */
function pageOfRows<T>(rows: T[], qs: URLSearchParams, list: string, count: string): Record<string, unknown> {
  const page = Math.max(1, Number(qs.get("page") ?? 1) || 1);
  const pageSize = Math.max(1, Number(qs.get("pageSize") ?? 25) || 25);
  return { [list]: rows.slice((page - 1) * pageSize, page * pageSize), [count]: rows.length, page, pageSize };
}

/** The month of October 2026, behind `fetchMock`. Everything a test changes is a field of the returned world. */
export function installWorld(fetchMock: Mock, over: Partial<World> = {}): World {
  const held = new Map<string, Promise<void>>();
  const requested: string[] = [];
  const world: World = {
    settings: { companyName: "UK Textiles Ltd", compensationFeatureEnabled: true },
    config: copy(CONFIG),
    ot: copy(OT_ROWS),
    otConfig: { ...OT_CONFIG },
    windows: copy(WINDOWS),
    windowsEnabled: true,
    claims: copy(CLAIMS),
    holidayEnabled: { master: true, holidayWork: true, workflow: true, canRaise: true },
    eligible: {
      [SUNDAY]: copy(ELIGIBLE_SUNDAY),
      "2026-10-04": copy(ELIGIBLE_FIRST_SUNDAY),
      "2026-10-13": copy(ELIGIBLE_WEEKDAY),
    },
    monthDays: copy(MONTH_DAYS),
    balances: copy(BALANCES),
    ledgers: copy(LEDGERS),
    ledger: copy(LEDGER),
    credits: copy(CREDITS),
    birthdayEnabled: true,
    birthdayComp: { 31: malaEntitlement() },
    birthdayUses: copy(BIRTHDAY_USES),
    placement: (qs) => placementOf(world, qs),
    otBalance: (employeeId) => otBalanceOf(world, employeeId),
    report: (qs) => reportOf(qs),
    departments: DEPARTMENTS,
    branches: BRANCHES,
    on: new Map(),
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
    if (failure) throw apiError(failure.status, failure.body ?? null);

    const body = options?.body ? (JSON.parse(String(options.body)) as Record<string, unknown>) : {};
    const call: Call = { method, url, body };
    if (method !== "GET") world.writes.push(call);
    const custom = world.on.get(`${method} ${path}`);
    if (custom) {
      const answer = custom(call, qs);
      if (answer instanceof Error) throw answer;
      return copy(answer);
    }

    const GET = method === "GET";
    switch (true) {
      case GET && path === "/api/payroll-settings":
        return copy(world.settings);
      case GET && path === "/api/compensation/config":
        return copy(world.config);
      case GET && path === "/api/departments":
        return copy(world.departments);
      case GET && path === "/api/branches":
        return copy(world.branches);
      case GET && path === "/api/compensation":
        return { results: copy(CTC_ROWS), count: CTC_ROWS.length };
      case GET && path === "/api/compensation/ot/balance":
        return copy(world.otBalance(Number(qs.get("employeeId"))));
      case GET && path === "/api/employees": {
        // the staff list of "Assign compensation": every employee of the month's OT records
        const seen = new Map<number, Record<string, unknown>>();
        for (const r of world.ot) {
          if (seen.has(r.employeeId)) continue;
          const [firstName, ...rest] = r.employeeName.split(" ");
          seen.set(r.employeeId, {
            id: r.employeeId,
            employeeCode: r.employeeCode,
            firstName,
            lastName: rest.join(" "),
            departmentName: r.department,
            employmentType: "staff",
            status: "active",
          });
        }
        return [...seen.values()];
      }
      case GET && path === "/api/compensation/ot": {
        const inMonth = qs.get("month") === "10" && qs.get("year") === "2026";
        const results = inMonth ? world.ot : [];
        return copy({
          results,
          count: results.length,
          settings: { otDetectionEnabled: true, otThresholdMinutes: 150, otCompensationType: "pay" },
          config: world.otConfig,
        });
      }
      case method === "POST" && path === "/api/compensation/ot/assign" && typeof body.source === "string":
        // HR assigns one OT item on a date (2026-11-30): an allowance is approved at once (the row reads used); a Type 2
        // value is sent to the Department Head, then HR (owner 2026-12-02: a pending claim, the row waits)
        return assignOnDate(world, body);
      case method === "POST" && path === "/api/compensation/ot/assign": {
        // every record goes through, as the server would: Payment is assigned at once, with the shifts and the date; a
        // Relaxation is SENT to the Department Head, then HR (2026-12-02): the row stays detected with its pending claim
        const results: OvertimeRow[] = [];
        const sentClaims: Record<string, unknown>[] = [];
        for (const rec of (body.records ?? []) as {
          employeeId: number;
          date: string;
          shifts?: number;
          claimDate?: string;
        }[]) {
          const row = world.ot.find((r) => r.employeeId === rec.employeeId && r.date === rec.date);
          if (!row) continue;
          const shifts = rec.shifts ?? row.suggestedShifts;
          if (body.mode === "relaxation") {
            const claimId = 3800 + sentClaims.length;
            Object.assign(row, {
              stage: "hod",
              claimId,
              claimable: false,
              claim: {
                id: claimId,
                kind: "ot_shift",
                status: "pending",
                stage: "hod",
                shifts,
                minutes: null,
                raisedByRole: "hr",
                hodName: "Suresh Raj",
                useDate: rec.claimDate ?? null,
                useShifts: shifts,
              },
            });
            sentClaims.push({
              employeeId: row.employeeId,
              date: row.date,
              claimId,
              useDate: rec.claimDate ?? null,
              shifts,
              applied: false,
              sent: true,
              stage: "hod",
              hodName: "Suresh Raj",
              approvalPath: "Department Head, then HR",
              message: `Sent to Suresh Raj for approval, then HR.`,
            });
            continue;
          }
          Object.assign(row, {
            status: "announced",
            statusLabel: "Assigned",
            canAssign: false,
            compensationType: body.mode,
            shifts,
            claimDate: rec.claimDate ?? null,
            announcedBy: "Meena",
          });
          results.push(copy(row));
        }
        return {
          assigned: results.length,
          results,
          skipped: [],
          sent: sentClaims.length,
          sentClaims,
          message:
            sentClaims.length > 0 ? `Sent ${sentClaims.length} to the Department Head for approval, then HR.` : null,
        };
      }
      case method === "POST" && path === "/api/compensation/ot/reject": {
        let rejected = 0;
        for (const rec of (body.records ?? []) as { employeeId: number; date: string }[]) {
          const row = world.ot.find(
            (r) => r.employeeId === rec.employeeId && r.date === rec.date && r.status === "detected",
          );
          if (row) {
            row.status = "rejected";
            row.statusLabel = "Rejected";
            row.canAssign = false;
            rejected += 1;
          }
        }
        return { rejected };
      }
      case method === "POST" && path === "/api/compensation/ot/announce":
        return { announced: ((body.records ?? []) as unknown[]).length, results: [] };
      case GET && path === "/api/compensation/windows": {
        // the list's filters (month, kind, today-and-upcoming / past, department, branch, reason or who) and paging
        const kind = qs.get("kind");
        const status = qs.get("status");
        const month = qs.get("month");
        const year = qs.get("year");
        const q = (qs.get("q") ?? "").toLowerCase();
        const matching = world.windows.filter(
          (w) =>
            (!kind || kind === "all" || w.kind === kind) &&
            (!month || Number(w.date.slice(5, 7)) === Number(month)) &&
            (!year || w.date.startsWith(year)) &&
            (!status || (status === "upcoming" ? w.date >= TODAY : w.date < TODAY)) &&
            (!qs.get("departmentId") || String(w.departmentId) === qs.get("departmentId")) &&
            (!qs.get("branchId") || String(w.branchId) === qs.get("branchId")) &&
            (!q || `${w.reason ?? ""} ${w.announcedBy ?? ""}`.toLowerCase().includes(q)),
        );
        return copy({
          ...pageOfRows(matching, qs, "results", "count"),
          truncated: false,
          today: TODAY,
          enabled: { master: true, windows: world.windowsEnabled, canAnnounce: world.windowsEnabled },
        });
      }
      case method === "POST" && path === "/api/compensation/windows": {
        const made = {
          id: 950,
          date: body.date,
          kind: body.kind,
          kindLabel: body.kind === "late_in" ? "Late-in" : "Early-out",
          time: body.time,
          reason: body.reason,
          branchId: body.branchId ?? null,
          branch: null,
          departmentId: body.departmentId ?? null,
          department: null,
          employeeIds: [],
          employeeCount: 0,
          covers: 214,
          allStaff: true,
          announcedBy: "Meena",
          createdAt: "2026-10-14T06:00:00+00:00",
          canDelete: true,
        } as CompensationWindow;
        world.windows.unshift(made);
        return made;
      }
      case method === "DELETE" && /^\/api\/compensation\/windows\/\d+$/.test(path): {
        const id = Number(path.split("/").pop());
        world.windows = world.windows.filter((w) => w.id !== id);
        return null;
      }
      case GET && path === "/api/compensation/holiday-work": {
        const status = qs.get("status");
        const results = world.claims.filter(
          (c) => c.kind === "holiday_work" && (!status || status === "all" || c.status === status),
        );
        return copy({
          results,
          count: results.length,
          truncated: false,
          month: qs.get("anyMonth") ? null : Number(qs.get("month") ?? 10),
          year: qs.get("anyMonth") ? null : Number(qs.get("year") ?? 2026),
          summary: {
            pending: world.claims.filter((c) => c.status === "pending").length,
            approved: world.claims.filter((c) => c.status === "approved").length,
            rejected: world.claims.filter((c) => c.status === "rejected").length,
            approvedShifts: 1,
            pendingShifts: 0.5,
          },
          enabled: world.holidayEnabled,
        });
      }
      case method === "POST" && path === "/api/compensation/holiday-work": {
        // every claim goes through, as the server would: raised by HR and waiting for the Department Head
        const day = String(body.workDate);
        const people = world.eligible[day]?.employees ?? [];
        const made = ((body.items ?? []) as { employeeId: number; shifts: number }[]).map((item, i) => {
          const who = people.find((p) => p.employeeId === item.employeeId);
          return {
            ...copy(CLAIMS[0]),
            id: 3100 + i,
            employeeId: item.employeeId,
            employeeCode: who?.employeeCode ?? `E${item.employeeId}`,
            employeeName: who?.employeeName ?? `Employee ${item.employeeId}`,
            workDate: day,
            shifts: item.shifts,
            reason: String(body.reason),
          } as CompensationClaim;
        });
        world.claims.unshift(...made);
        return { created: made.length, warnings: [], claims: made };
      }
      case GET && path === "/api/compensation/holiday-work/eligible": {
        const day = qs.get("date") ?? "";
        const found = world.eligible[day];
        if (!found) throw apiError(400, { error: "date must be a date (YYYY-MM-DD)." });
        return copy({ ...found, enabled: world.holidayEnabled });
      }
      case method === "DELETE" && /^\/api\/compensation\/holiday-work\/\d+$/.test(path): {
        const id = Number(path.split("/").pop());
        world.claims = world.claims.filter((c) => c.id !== id);
        return null;
      }
      case GET && path === "/api/compensation/balance": {
        const employeeId = qs.get("employeeId");
        if (employeeId) {
          const detail = world.ledgers[Number(employeeId)];
          if (!detail) throw apiError(404, { error: "Employee not found" });
          return copy(detail);
        }
        const q = (qs.get("q") ?? "").toLowerCase();
        const matching = world.balances.filter(
          (b) =>
            (!qs.get("departmentId") || String(b.departmentId) === qs.get("departmentId")) &&
            (!qs.get("branchId") || String(b.branchId) === qs.get("branchId")) &&
            (!q || `${b.employeeName} ${b.employeeCode}`.toLowerCase().includes(q)),
        );
        const total = (key: "earned" | "used" | "pending" | "available") =>
          Math.round(matching.reduce((t, b) => t + b[key], 0) * 100) / 100;
        return copy({
          ...pageOfRows(matching, qs, "items", "total"),
          summary: {
            employees: matching.filter((b) => b.available > 0).length,
            earned: total("earned"),
            used: total("used"),
            pending: total("pending"),
            available: total("available"),
          },
        });
      }
      case GET && path === "/api/compensation/credits":
        return { results: copy(world.credits), count: world.credits.length };
      case GET && path === "/api/compensation/birthdays":
        return birthdaysOf(
          (qs.get("period") ?? "today") as "today",
          qs.get("date") ?? TODAY,
          world.birthdayEnabled,
          qs,
        );
      case GET && path === "/api/compensation/reports":
        return copy(world.report(qs));
      // ── Birthday Compensation on a chosen date (2026-11-25) ──
      case GET && path === "/api/compensation/birthday-compensation": {
        const found = world.birthdayComp[Number(qs.get("employeeId"))];
        if (!found) throw apiError(404, { error: "Employee not found.", code: "not_found" });
        return copy(found);
      }
      case GET && path === "/api/compensation/birthday-compensation/uses": {
        // the uses list (2026-12-02): status applied = every use not approved; month / year = the day used
        const status = qs.get("status") ?? "all";
        const month = qs.get("month");
        const year = qs.get("year");
        const q = (qs.get("q") ?? "").toLowerCase();
        const keyOf = (u: BirthdayCompUse) => (u.status === "pending" ? u.statusKey : u.status);
        const matching = world.birthdayUses.filter(
          (u) =>
            (status === "all" ||
              (status === "applied" && u.status !== "approved") ||
              (status === "waiting_hod" && keyOf(u) === "pending") ||
              (status === "waiting_hr" && keyOf(u) === "pending_hr") ||
              u.status === status) &&
            (!month || Number(u.useDate.slice(5, 7)) === Number(month)) &&
            (!year || u.useDate.startsWith(year)) &&
            (!qs.get("departmentId") || String(u.departmentId) === qs.get("departmentId")) &&
            (!q || `${u.employeeName} ${u.employeeCode}`.toLowerCase().includes(q)),
        );
        return copy({
          ...pageOfRows(matching, qs, "items", "total"),
          summary: { byStatus: {}, pendingDays: 0, approvedDays: 0 },
        });
      }
      case method === "POST" && path === "/api/compensation/birthday-compensation/uses": {
        // placed for the employee, as the server would: waiting for the Department Head, holding its part of the 1.00
        const ent = world.birthdayComp[Number(body.employeeId)];
        if (!ent) throw apiError(404, { error: "Employee not found.", code: "not_found" });
        const portion = String(body.portion) as BirthdayCompPortion;
        const days = portion === "full" ? 1 : 0.5;
        const use = compUse(500 + ent.uses.length, {
          useDate: String(body.useDate),
          portion,
          portionLabel: portion === "full" ? "Full day" : portion === "first_half" ? "First half" : "Second half",
          days,
          reason: (body.reason as string | undefined) ?? null,
        });
        ent.uses.push(use);
        if (ent.days) ent.days.held += days;
        return use;
      }
      case method === "DELETE" && /^\/api\/compensation\/birthday-compensation\/uses\/\d+$/.test(path): {
        const id = Number(path.split("/").pop());
        const listed = world.birthdayUses.find((u) => u.id === id);
        if (listed) {
          Object.assign(listed, {
            status: "withdrawn",
            statusKey: "withdrawn",
            statusLabel: "Withdrawn",
            canWithdraw: false,
          });
        }
        for (const ent of Object.values(world.birthdayComp)) {
          const use = ent.uses.find((u) => u.id === id);
          if (!use) continue;
          use.status = "withdrawn";
          use.statusKey = "withdrawn";
          use.statusLabel = "Withdrawn";
          use.canWithdraw = false;
          if (ent.days) ent.days.held = Math.max(0, ent.days.held - use.days);
          return copy(use);
        }
        if (listed) return copy(listed);
        throw apiError(404, { error: "Birthday Compensation request not found.", code: "not_found" });
      }
      // ── compensation days on a chosen date (2026-11-28) ──
      case GET && path === "/api/compensation/placements/calendar":
        return copy(world.placement(qs));
      case method === "POST" && path === "/api/compensation/placements": {
        // placed for the employee, as the server would: one claim waiting for the Department Head, then HR
        const source = (body.source ?? {}) as { type?: string; id?: number; date?: string };
        const kind =
          source.type === "overtime" ? "ot_shift" : source.type === "holiday_work" ? "holiday_work" : "use_balance";
        const made = {
          ...copy(CLAIMS[0]),
          id: 3400 + world.claims.length,
          employeeId: Number(body.employeeId),
          kind,
          workDate: kind === "use_balance" ? String(body.useDate) : String(source.date ?? body.useDate),
          shifts: Number(body.creditShifts ?? body.shifts),
          hrStep: true,
          stage: "hod",
          useDate: String(body.useDate),
          useShifts: Number(body.shifts),
          statusLabel: "Waiting for the Department Head",
          reason: String(body.reason ?? ""),
        } as CompensationClaim;
        world.claims.unshift(made);
        const row = kind === "use_balance" ? world.balances.find((x) => x.employeeId === made.employeeId) : undefined;
        if (row) {
          row.pending += made.useShifts ?? 0;
          row.available -= made.useShifts ?? 0;
        }
        return {
          claim: made,
          message: `Sent to the Department Head: ${Number(body.shifts).toFixed(2)} shift on ${String(body.useDate)}. HR approves it after the Department Head.`,
        };
      }
      case method === "PATCH" && /^\/api\/compensation\/placements\/\d+\/decision$/.test(path): {
        const id = Number(path.split("/")[4]);
        const found = world.claims.find((c) => c.id === id);
        if (!found) throw apiError(404, { error: "Claim not found.", code: "not_found" });
        Object.assign(found, {
          status: body.status,
          stage: null,
          reviewedBy: "Meena",
          reviewComment: (body.comment as string | undefined) ?? null,
          statusLabel: body.status === "approved" ? "Approved" : "Rejected",
        });
        return { claim: copy(found) };
      }
      // ── the claim workflow (Compensation Leave B) ──
      case GET && path === "/api/compensation/claims": {
        const month = qs.get("month");
        const year = qs.get("year");
        const q = (qs.get("q") ?? "").toLowerCase();
        // everything but the status and the kind: the tiles count by those
        const scoped = world.claims.filter(
          (c) =>
            (qs.get("anyMonth") || !month || Number(c.workDate.slice(5, 7)) === Number(month)) &&
            (qs.get("anyMonth") || !year || c.workDate.startsWith(year)) &&
            (!qs.get("employeeId") || String(c.employeeId) === qs.get("employeeId")) &&
            (!qs.get("departmentId") || String(c.departmentId) === qs.get("departmentId")) &&
            (!qs.get("branchId") || String(c.branchId) === qs.get("branchId")) &&
            (!qs.get("raisedBy") || c.raisedByRole === qs.get("raisedBy")) &&
            (!q || `${c.employeeName} ${c.employeeCode}`.toLowerCase().includes(q)),
        );
        const count = (key: (c: CompensationClaim) => string) =>
          scoped.reduce<Record<string, number>>((acc, c) => ({ ...acc, [key(c)]: (acc[key(c)] ?? 0) + 1 }), {});
        const shiftsOf = (status: string) =>
          scoped.filter((c) => c.status === status).reduce((t, c) => t + c.shifts, 0);
        const matching = scoped.filter(
          (c) =>
            // "applied" (2026-12-02): waiting or rejected; a kind may be several, joined by commas
            (!qs.get("status") ||
              (qs.get("status") === "applied"
                ? c.status === "pending" || c.status === "rejected"
                : c.status === qs.get("status"))) &&
            (!qs.get("kind") || (qs.get("kind") ?? "").split(",").includes(c.kind)),
        );
        return copy({
          ...pageOfRows(matching, qs, "items", "total"),
          summary: {
            byStatus: count((c) => c.status),
            byKind: count((c) => c.kind),
            pendingShifts: shiftsOf("pending"),
            approvedShifts: shiftsOf("approved"),
            // the review fix: what waits, split into credits (in) and days off (out)
            pendingCreditShifts: scoped
              .filter((c) => c.status === "pending" && c.kind !== "use_balance")
              .reduce((t, c) => t + c.shifts, 0),
            pendingUseShifts: scoped
              .filter((c) => c.status === "pending" && c.kind === "use_balance")
              .reduce((t, c) => t + c.shifts, 0),
          },
          enabled: world.holidayEnabled,
        });
      }
      case method === "POST" && path === "/api/compensation/claims": {
        // HR claims for employees: every item goes through, waiting for the Department Head
        const made = ((body.items ?? []) as { employeeId: number; shifts?: number; overtimeRecordId?: number }[]).map(
          (item, i) =>
            ({
              ...copy(CLAIMS[0]),
              id: 3200 + world.claims.length + i,
              employeeId: item.employeeId,
              employeeCode: `E${item.employeeId}`,
              employeeName: `Employee ${item.employeeId}`,
              kind: body.kind,
              workDate: String(body.date),
              shifts: item.shifts ?? 1,
              overtimeRecordId: item.overtimeRecordId ?? null,
              reason: String(body.reason),
            }) as CompensationClaim,
        );
        world.claims.unshift(...made);
        return { created: made.length, warnings: [], claims: made };
      }
      case method === "DELETE" && /^\/api\/compensation\/claims\/\d+$/.test(path): {
        const id = Number(path.split("/").pop());
        world.claims = world.claims.filter((c) => c.id !== id);
        return null;
      }
      case method === "POST" && path === "/api/compensation/use": {
        const made = {
          ...copy(CLAIMS[0]),
          id: 3300 + world.claims.length,
          employeeId: Number(body.employeeId),
          kind: "use_balance",
          workDate: String(body.date),
          useDate: String(body.date),
          shifts: Number(body.shifts),
          reason: String(body.reason),
        } as CompensationClaim;
        world.claims.unshift(made);
        const row = world.balances.find((b) => b.employeeId === made.employeeId);
        if (row) {
          row.pending += made.shifts;
          row.available -= made.shifts;
        }
        return made;
      }
      case GET && path === "/api/compensation/ledger": {
        const month = qs.get("month");
        const year = qs.get("year");
        const q = (qs.get("q") ?? "").toLowerCase();
        const matching = world.ledger.filter(
          (r) =>
            (!qs.get("entryType") || r.type === qs.get("entryType")) &&
            (!qs.get("source") || r.source === qs.get("source")) &&
            (!month || Number(r.date.slice(5, 7)) === Number(month)) &&
            (!year || r.date.startsWith(year)) &&
            (!qs.get("employeeId") || String(r.employeeId) === qs.get("employeeId")) &&
            (!qs.get("departmentId") || String(r.departmentId) === qs.get("departmentId")) &&
            (!qs.get("branchId") || String(r.branchId) === qs.get("branchId")) &&
            (!q || `${r.employeeName} ${r.employeeCode}`.toLowerCase().includes(q)),
        );
        return copy(pageOfRows(matching, qs, "items", "total"));
      }
      case GET && path === "/api/compensation/holiday-work/month": {
        const key = `${qs.get("year")}-${String(qs.get("month")).padStart(2, "0")}`;
        return copy({ days: world.monthDays[key] ?? [], defaultDate: SUNDAY, maxAgeDays: 45 });
      }
      default:
        world.unexpected.push(`${method} ${url}`);
        throw new Error(`unexpected request ${method} ${url}`);
    }
  });
  return world;
}

/** The claim window of an OT record's source (2026-12-01): its dates, and a refusal once it has expired. */
function windowOf(row: OvertimeRow) {
  const expired = row.claimStatus === "expired";
  return {
    expiresOn: row.expiresOn ?? null,
    usableFrom: row.usableFrom ?? null,
    // the claim deadline (2026-12-02): the same day as expiresOn, and the last day it can be used on
    claimBy: row.claimBy ?? row.expiresOn ?? null,
    usableUntil: row.usableUntil ?? null,
    ...(expired
      ? {
          canPlace: false,
          canClaim: false,
          refusal: "The claim window of this overtime has closed, so it has expired.",
          refusalCode: "expired",
        }
      : {}),
  };
}

/** The calendar the fake server answers for a source: the employee's balance, a credit claim, a Type 2 OT record or a
 *  day off worked, read from the world (October 2026 unless `month` says otherwise). */
function placementOf(world: World, qs: URLSearchParams): PlacementCalendar {
  const employeeId = Number(qs.get("employeeId"));
  const month = qs.get("month") ?? "2026-10";
  const raw = qs.get("source") ?? "balance";
  const [type, value = ""] = raw.split(":");
  let source = placementSource();
  if (type === "claim") {
    const c = world.claims.find((x) => x.id === Number(value));
    if (!c)
      throw apiError(404, { error: "That compensation credit was not found for this employee.", code: "not_found" });
    const overtime = c.kind === "ot_shift";
    source = placementSource({
      type: "claim",
      id: c.id,
      compType: overtime ? "overtime" : "sunday",
      compTypeLabel: overtime ? "Overtime compensation" : "Sunday compensation",
      title: overtime ? `OT credit of ${c.workDate}` : `Sunday worked on ${c.workDate}`,
      workDate: c.workDate,
      claimId: c.id,
      total: c.shifts,
      placed: c.placed ?? 0,
      left: c.leftToPlace ?? 0,
    });
  } else if (type === "overtime") {
    const row = world.ot.find((r) => r.id === Number(value));
    if (!row)
      throw apiError(404, { error: "That overtime record was not found for this employee.", code: "not_found" });
    const credit = row.creditShifts ?? 0;
    source = placementSource({
      type: "overtime",
      id: row.id,
      compType: "shift",
      compTypeLabel: "Shift compensation",
      title: `Overtime of ${row.date}`,
      workDate: row.date,
      overtimeRecordId: row.id,
      total: credit,
      left: credit,
      placesAtOnce: true,
      ...windowOf(row),
    });
  } else if (type === "allowance") {
    // a Type 1 allowance placed on a chosen date (2026-11-30): late days with their minutes, days to come selectable
    const row = world.ot.find((r) => r.id === Number(value));
    if (!row)
      throw apiError(404, { error: "That overtime record was not found for this employee.", code: "not_found" });
    source = placementSource({
      type: "allowance",
      id: row.id,
      compType: "shift",
      compTypeLabel: "OT allowance",
      title: `OT allowance of ${row.date}`,
      workDate: row.date,
      overtimeRecordId: row.id,
      total: 0,
      left: 0,
      minutes: row.allowanceMinutes,
      placesAtOnce: true,
      ...windowOf(row),
    });
    return allowanceCalendar(placementCalendar(source, month, { placements: [] }), row.allowanceMinutes);
  } else if (type === "relaxation") {
    // Type 2 Assign -> Relaxation "Choose date" (2026-11-28): the OT month, the row's shifts
    const row = world.ot.find((r) => r.id === Number(value));
    if (!row)
      throw apiError(404, { error: "That overtime record was not found for this employee.", code: "not_found" });
    const shifts = Number(qs.get("shifts") ?? row.suggestedShifts ?? 0);
    source = placementSource({
      type: "relaxation",
      id: row.id,
      compType: "shift",
      compTypeLabel: "Shift compensation",
      title: `Overtime of ${row.date}`,
      workDate: row.date,
      overtimeRecordId: row.id,
      total: shifts,
      left: shifts,
      assignOnly: true,
    });
  } else if (type === "holiday_work") {
    source = placementSource({
      type: "holiday_work",
      date: value,
      compType: "sunday",
      compTypeLabel: "Sunday compensation",
      title: `Sunday worked on ${value}`,
      workDate: value,
      creditFixed: false,
      placesAtOnce: true,
    });
  } else {
    const available = world.balances.find((b) => b.employeeId === employeeId)?.available ?? 0;
    source = placementSource({
      total: available,
      left: available,
      canPlace: available > 0,
      refusal: available > 0 ? null : "There is no compensation balance available to place.",
      refusalCode: available > 0 ? null : "nothing_left",
    });
  }
  return placementCalendar(source, month);
}

/**
 * A Type 1 allowance's month (2026-11-30): on 8 Oct the employee was late by 12 min (the allowance covers it), on 9 Oct by
 * 45 min (more than it covers), the other days worked were on time; today and the days to come can take it. Nothing else
 * can.
 */
function allowanceCalendar(cal: PlacementCalendar, minutes: number): PlacementCalendar {
  const LATE: Record<string, number> = { "2026-10-08": 12, "2026-10-09": 45 };
  cal.days = cal.days.map((d) => {
    const day = { ...d, amounts: [], suggested: null, room: 0 };
    const late = LATE[d.date];
    if (late !== undefined && d.status === "present") {
      return {
        ...day,
        // as ot_claims.AllowanceDay sends it: a past day stays "present", the label says how late
        status: "present",
        label: `Late ${late} min`,
        isLate: true,
        lateMinutes: late,
        firstPunch: late === 12 ? "09:12" : "09:45",
        selectable: late <= minutes,
        reason: late <= minutes ? null : `Late by ${late} min: more than the ${minutes} min allowance covers.`,
      };
    }
    if (d.status === "today" || d.status === "future") return { ...day, selectable: true, reason: null };
    if (d.status === "present")
      return { ...day, selectable: false, reason: "On time: there is nothing for the allowance to cover." };
    return { ...day, selectable: false };
  });
  return cal;
}

/** One employee's OT items as GET /compensation/ot/balance answers them, read from the month's rows. */
function otBalanceOf(world: World, employeeId: number): Record<string, unknown> {
  const mine = world.ot.filter((r) => r.employeeId === employeeId);
  const allowance = mine
    .filter((r) => r.otType === "allowance")
    .map((r) => ({
      recordId: r.id,
      type: "allowance",
      workDate: r.date,
      extraMinutes: r.otMinutes,
      lastPunch: r.lastPunchOut,
      minutes: r.allowanceMinutes,
      status: r.claimStatus ?? "auto",
      statusLabel: null,
      canClaim: r.claimStatus === "available",
      canUseToday: false,
      claim: null,
    }));
  const shift = mine
    .filter((r) => r.otType === "shift" && r.status === "detected")
    .map((r) => ({
      recordId: r.id,
      type: "shift",
      workDate: r.date,
      extraMinutes: r.otMinutes,
      lastPunch: r.lastPunchOut,
      shifts: r.creditShifts ?? r.suggestedShifts,
      status: r.claimable && !r.claim ? "available" : r.claim?.status === "approved" ? "placed" : "pending_hod",
      statusLabel: null,
      canClaim: r.claimable === true && !r.claim,
      canUseToday: false,
      claim: null,
    }));
  const count = (items: { status: string }[], status: string) => items.filter((i) => i.status === status).length;
  const who = mine[0];
  return {
    employee: who
      ? {
          employeeId,
          employeeCode: who.employeeCode,
          employeeName: who.employeeName,
          department: who.department,
        }
      : null,
    isStaff: true,
    enabled: true,
    otClaimsFrom: world.otConfig.otClaimsFrom ?? null,
    hod: { name: "Suresh Raj", canApprove: true, problem: null },
    allowance: {
      available: count(allowance, "available"),
      availableMinutes: allowance.filter((i) => i.status === "available").reduce((t, i) => t + i.minutes, 0),
      pending: count(allowance, "pending"),
      used: count(allowance, "used"),
      items: allowance,
    },
    shift: {
      available: count(shift, "available"),
      availableShifts: shift.filter((i) => i.status === "available").reduce((t, i) => t + (i.shifts ?? 0), 0),
      pending: count(shift, "pending_hod"),
      placed: count(shift, "placed"),
      items: shift,
    },
  };
}

/** POST /compensation/ot/assign with a source (2026-11-30): the item approved at once on the day, as HR's claim. */
function assignOnDate(world: World, body: Record<string, unknown>) {
  const [type, value = ""] = String(body.source).split(":");
  const row = world.ot.find((r) => r.id === Number(value) && r.employeeId === Number(body.employeeId));
  if (!row) throw apiError(404, { error: "That overtime record was not found for this employee.", code: "not_found" });
  const useDate = String(body.useDate);
  const id = 3600 + world.writes.length;
  if (type === "allowance") {
    Object.assign(row, {
      claimStatus: "used",
      useDate,
      claimId: id,
      canAssign: false,
      claimable: false,
      claim: {
        id,
        kind: "ot_allowance",
        status: "approved",
        shifts: null,
        minutes: row.allowanceMinutes,
        raisedByRole: "hr",
      },
    });
  } else {
    const shifts = row.creditShifts ?? row.suggestedShifts ?? 0;
    Object.assign(row, {
      claimable: false,
      claim: {
        id,
        kind: "ot_shift",
        status: "pending",
        stage: "hod",
        shifts,
        minutes: null,
        raisedByRole: "hr",
        hodName: "Suresh Raj",
        useDate,
        useShifts: shifts,
      },
    });
  }
  const claim = {
    ...copy(CLAIMS[0]),
    id,
    employeeId: row.employeeId,
    kind: type === "allowance" ? "ot_allowance" : "ot_shift",
    status: type === "allowance" ? "approved" : "pending",
    stage: type === "allowance" ? null : "hod",
    hrStep: type !== "allowance",
    workDate: row.date,
    useDate,
    overtimeRecordId: row.id,
    reason: String(body.reason ?? ""),
  };
  const sent = type !== "allowance";
  return {
    claim,
    // 2026-12-02: a Type 2 value is sent (Department Head, then HR), an allowance applied
    applied: !sent,
    sent,
    stage: sent ? "hod" : null,
    hodName: sent ? "Suresh Raj" : null,
    approvalPath: sent ? "Department Head, then HR" : "HR (applies at once)",
    // the server's own wording (ot_claims.created_message)
    message:
      type === "allowance"
        ? `Applied: the ${row.allowanceMinutes} min OT allowance of ${row.employeeName} is placed on ${useDate}.`
        : `Sent to Suresh Raj for approval, then HR: ${(row.creditShifts ?? row.suggestedShifts ?? 0).toFixed(2)} shift of OT compensation on ${useDate} for ${row.employeeName}.`,
  };
}

// ── mounting ──

let root: Root | null = null;
let host: HTMLElement | null = null;

/** Opens `url` (the address bar) and renders the Compensation page. */
export function mountPage(url: string) {
  window.history.replaceState(null, "", url);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0, staleTime: Infinity, gcTime: Infinity } },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(Compensation))));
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

/** The clock: 14 October 2026, 11:30 in India (so `todayIst()` says 2026-10-14). Only Date is faked; timers stay real. */
export function freezeClock() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-14T06:00:00Z"));
}

// ── DOM helpers ──

export const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
export const all = (id: string) => [...document.body.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
export const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
export const must = (id: string): HTMLElement => {
  const el = q(id);
  if (!el) throw new Error(`no [data-testid="${id}"]; the page shows: ${text(document.body).slice(0, 500)}`);
  return el;
};
export const click = (el: Element | null | undefined) =>
  act(() => el!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
export const press = (el: Element, key: string) =>
  act(() => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
export const typeInto = (input: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(() => {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
export const settle = (ms = 0) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/** Keeps the page turning (inside act) until `check` holds. */
export async function waitFor(check: () => boolean, what: string, timeoutMs = 4000) {
  const started = Date.now();
  // Date is faked: count real time with performance.now
  const t0 = performance.now();
  void started;
  while (!check()) {
    if (performance.now() - t0 > timeoutMs)
      throw new Error(`timed out waiting for ${what}: ${text(document.body).slice(0, 400)}`);
    await settle(8);
  }
}

/** A tab of the page (the tab row draws each label twice, so the role is the handle). */
/** The labels (with their counts) of a strip of nested subtabs, `<testId>` being the strip's wrapper (`leave-holiday-nested`). */
export const nestedLabels = (testId: string): string[] =>
  [...document.body.querySelectorAll(`[data-testid="${testId}-strip"] [role="tab"]`)].map((t) => text(t));

/** One tab of a strip of nested subtabs, by its value. */
export const nestedTab = (testId: string, value: string): HTMLElement =>
  document.body.querySelector<HTMLElement>(`[data-testid="${testId}-${value}"]`)!;

export const tab = (name: string): HTMLElement =>
  [...document.body.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => text(t).startsWith(name))!;

/** Picks an option of a Radix select: opens it from its trigger, clicks the option, in one go. */
export const pickOption = (trigger: HTMLElement, label: string | RegExp) => {
  press(trigger, "ArrowDown");
  const option = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((o) =>
    typeof label === "string" ? text(o) === label : label.test(text(o)),
  );
  if (!option)
    throw new Error(
      `no option ${label}: ${[...document.body.querySelectorAll('[role="option"]')].map(text).join(" | ")}`,
    );
  click(option);
};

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

/** The request bodies of every change to this path. */
export const bodiesOf = (world: World, method: string, path: string): Record<string, unknown>[] =>
  world.writes.filter((w) => w.method === method && w.url.split("?")[0] === path).map((w) => w.body);
