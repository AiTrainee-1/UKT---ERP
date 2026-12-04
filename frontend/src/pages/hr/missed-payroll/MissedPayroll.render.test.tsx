import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  MissedBankCheck,
  MissedBankExport,
  MissedBatch,
  MissedEntry,
  MissedMainState,
  MissedRow,
  MissedStatus,
} from "@/lib/api-client/custom-hooks/missed-payroll";
import MissedPayroll from "../MissedPayroll";
import { todayIso } from "./logic";

// The Missed Payroll page in jsdom against a fake /api/missed-payroll server (the real hooks and fetch layer).
// The stage tabs (owner 2026-12-03): Pending -> Generated -> Confirmed -> Finalized -> Paid with live counts, a record
// leaving its tab after each step (the list refetched from the fake server), an old status in the address read as its
// stage, each tab listing everyone who reached its stage (waiting first; the ones that moved on with View in <stage>),
// only the waiting rows tickable and only the stage's next steps in the bulk bar, never a paid record tickable. Staff: the people moved here from the
// Staff Payroll pages, Generate in batches of 20, Confirm, Finalize behind its dialog with the server's refusals, Mark
// as paid with its day, Remove (back to the Staff Payroll page), a unit login, the exports (bank check first), the
// figures and attendance sheets, the empty tabs. Production: its automatic list in Pending, its entries by stage.

const h = vi.hoisted(() => ({
  toast: vi.fn(),
  saved: vi.fn(),
  user: { role: "hr", employeeId: null, isSuperAdmin: true } as Record<string, unknown>,
}));

vi.mock("@/components/HrLayout", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/PageRefreshBar", () => ({ RefreshButton: () => null }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/lib/exportUtils", async (original) => ({
  ...(await original<typeof import("@/lib/exportUtils")>()),
  downloadBlob: (blob: Blob, name: string) => h.saved(blob, name),
}));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ user: h.user }),
}));
// the attendance editor is the HRMS's own (tested with Payroll Details): here only where it is put and what it is given
vi.mock("@/pages/hr/payroll-details/DayAttendanceEdit", () => ({
  DayAttendanceEdit: ({ employeeId, date }: { employeeId: number; date: string }) =>
    createElement("div", { "data-testid": "stub-day-edit" }, `edit ${employeeId} ${date}`),
}));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
});

// ── the fake server ──────────────────────────────────────────────────────────

let nextEntryId = 500;

const entry = (status: MissedStatus, over: Partial<MissedEntry> = {}): MissedEntry => {
  const moved = status === "moved";
  return {
    id: nextEntryId++,
    status,
    category: "not_generated",
    gross: moved ? null : 24000,
    deductions: moved ? null : 900,
    net: moved ? null : 23100,
    payRanges: [],
    payDays: 0,
    replacesPayrollId: null,
    payrollId: status === "done" || status === "paid" ? 77 : null,
    generatedAt: moved ? null : "2026-11-23T10:00:00+05:30",
    generatedBy: moved ? null : "Admin",
    clearedAt: null,
    clearedBy: null,
    doneAt: null,
    doneBy: null,
    paidAt: null,
    paidBy: null,
    paidOn: status === "paid" ? "2026-11-22" : null,
    movedFrom: null,
    movedAt: "2026-12-03T09:00:00+05:30",
    movedBy: "Meena",
    ...over,
  };
};

const emp = (id: number, over: Partial<MissedRow> = {}): MissedRow => ({
  id,
  code: String(30000 + id),
  name: `EMPLOYEE ${id}`,
  status: "active",
  departmentId: 3,
  department: "ACCOUNTS",
  designationId: 5,
  designation: "ACCOUNTANT",
  branchId: 1,
  unit: "Head Office",
  joinDate: "2024-01-10",
  salary: 25000,
  payCycle: null,
  bankIssue: null,
  category: "not_generated",
  categoryLabel: "Not generated",
  reason: "Skipped: not in the November 2026 payroll when it was finalized.",
  detail: null,
  payroll: null,
  entry: null,
  canGenerate: true,
  cannotGenerate: null,
  payDays: null,
  ...over,
});

const LABEL = { hold: "Hold", new_joiners: "New Joiners", skipped: "Skipped", not_included: "Not Included" } as const;

/** Someone moved here from a Staff Payroll page, in a status. */
const moved = (id: number, from: keyof typeof LABEL, status: MissedStatus, over: Partial<MissedRow> = {}) =>
  emp(id, {
    movedFrom: from,
    movedFromLabel: LABEL[from],
    movedAt: "2026-12-03T09:00:00+05:30",
    movedBy: "Meena",
    canGenerate: status === "moved" || status === "generated",
    cannotGenerate: status === "moved" || status === "generated" ? null : "Finalized: paid separately on this page.",
    entry: entry(status, { movedFrom: from, category: over.category ?? "not_generated" }),
    ...over,
  });

const staffRows = (): MissedRow[] => [
  moved(1, "hold", "moved", {
    name: "SURYA M",
    category: "on_hold",
    categoryLabel: "On hold",
    reason: "Salary on hold for November 2026: the regular payroll leaves held salaries out.",
    detail: "Held by Admin.",
  }),
  moved(2, "skipped", "moved", {
    name: "NO RATE",
    category: "no_salary",
    categoryLabel: "Salary not fixed",
    salary: null,
    canGenerate: false,
    cannotGenerate: "Set the monthly salary on the employee's profile first.",
  }),
  moved(3, "skipped", "generated", { name: "MEENA R" }),
  moved(4, "new_joiners", "cleared", { name: "NEW PERSON", category: "new_joiner", categoryLabel: "New joiners" }),
  moved(5, "not_included", "moved", {
    name: "OLD HAND",
    status: "inactive",
    category: "inactive",
    categoryLabel: "Inactive",
    reason: "Inactive employee: the regular payroll leaves inactive employees out.",
  }),
  moved(7, "skipped", "done", { name: "DONE ONE" }),
  moved(8, "hold", "paid", { name: "PAID ONE", category: "on_hold" }),
  // 25 more waiting to generate: 28 can be generated in all (1, 3, 5 and these)
  ...Array.from({ length: 25 }, (_, i) => moved(100 + i, "skipped", "moved")),
];

const productionRows = (): MissedRow[] => [
  emp(201, {
    name: "WORKER ONE",
    department: "STITCHING",
    salary: 650,
    payCycle: "weekly",
    reason: "Worked days of November 2026 that no payroll pays yet (Weekly cycle).",
    canGenerate: false,
    cannotGenerate: "November 2026 has not ended yet: production pay is worked out once the month is over.",
    payDays: {
      ranges: [["2026-11-17", "2026-11-30"]],
      text: "17 Nov - 30 Nov",
      days: 14,
      worked: 5,
    },
  }),
  emp(202, {
    name: "WORKER TWO",
    department: "STITCHING",
    salary: 650,
    payCycle: "weekly",
    entry: entry("generated", { net: 4000 }),
  }),
  emp(203, {
    name: "WORKER THREE",
    department: "STITCHING",
    salary: 650,
    payCycle: "weekly",
    canGenerate: false,
    entry: entry("paid", { net: 3000, batchId: 85, batchCode: "MPB-P-2026-11-001" }),
  }),
];

/** A payment batch of the fake server. */
const batchOf = (
  id: number,
  code: string,
  kind: "staff" | "production",
  count: number,
  total: number,
): MissedBatch => ({
  id,
  code,
  kind,
  month: 11,
  year: 2026,
  createdAt: "2026-11-22T10:10:00Z",
  createdBy: "Meena",
  paidOn: "2026-11-22",
  employeeCount: count,
  totalNet: total,
});

type Call = { method: string; path: string; params: URLSearchParams; body: Record<string, unknown> | undefined };

const server = {
  rows: [] as MissedRow[],
  canEdit: true,
  wholeCompany: true,
  mainState: "finalized" as MissedMainState,
  /** Refuse Done for these employee ids, with the server's reason. */
  refuseDone: new Set<number>(),
  calls: [] as Call[],
  batches: [] as MissedBatch[],
  /** batch id -> its bank-file downloads */
  exports: {} as Record<number, MissedBankExport[]>,
};

/** The staff fixtures' paid one (8) is in batch 81. */
function seedBatches() {
  const paid = server.rows.find((r) => r.id === 8);
  if (paid?.entry) paid.entry = { ...paid.entry, batchId: 81, batchCode: "MPB-S-2026-11-001" };
  server.batches = [
    batchOf(81, "MPB-S-2026-11-001", "staff", 1, 23100),
    batchOf(85, "MPB-P-2026-11-001", "production", 1, 3000),
  ];
  server.exports = {
    81: [
      {
        id: 1,
        exportedAt: "2026-11-22T10:20:00Z",
        exportedBy: "Meena",
        fileName: "Missed-Payroll-Staff-November-2026-MPB-S-2026-11-001-Bank-File.xlsx",
        rows: 1,
        total: 23100,
      },
    ],
  };
}

const withExports = (b: MissedBatch): MissedBatch => ({
  ...b,
  bankExports: (server.exports[b.id] ?? []).length,
  lastBankExportAt: server.exports[b.id]?.[0]?.exportedAt ?? null,
});

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

const file = (name: string) =>
  new Response(new Blob(["PK"], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), {
    status: 200,
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${name}"`,
    },
  });

function summary(rows: MissedRow[]) {
  const byCategory: Record<string, number> = {
    not_generated: 0,
    no_salary: 0,
    on_hold: 0,
    new_joiner: 0,
    not_cleared: 0,
    inactive: 0,
  };
  const byStatus: Record<string, number> = { moved: 0, generated: 0, cleared: 0, done: 0, paid: 0 };
  const netByStatus: Record<string, number> = { moved: 0, generated: 0, cleared: 0, done: 0, paid: 0 };
  const byMovedFrom: Record<string, number> = { hold: 0, new_joiners: 0, skipped: 0, not_included: 0 };
  for (const r of rows) {
    byCategory[r.category] += 1;
    if (r.movedFrom) byMovedFrom[r.movedFrom] += 1;
    if (r.entry) {
      byStatus[r.entry.status] += 1;
      netByStatus[r.entry.status] += r.entry.net ?? 0;
    }
  }
  return {
    total: rows.length,
    active: rows.filter((r) => r.status === "active").length,
    inactive: rows.filter((r) => r.status !== "active").length,
    byCategory,
    byStatus,
    netByStatus,
    byMovedFrom,
  };
}

const who = (r: MissedRow) => ({ employeeId: r.id, employeeCode: r.code, name: r.name });

function step(ids: number[], from: MissedStatus[], to: MissedStatus | null, reason: string) {
  const done: number[] = [];
  const refused: unknown[] = [];
  for (const id of ids) {
    const r = server.rows.find((x) => x.id === id)!;
    if (!r.entry || !from.includes(r.entry.status)) {
      refused.push({ ...who(r), reason });
      continue;
    }
    done.push(r.entry.id);
    if (to === null) {
      server.rows = server.rows.filter((x) => x.id !== id);
    } else {
      r.entry = { ...r.entry, status: to };
      r.canGenerate = to === "generated";
    }
  }
  return { done, refused };
}

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const url = new URL(raw, "http://localhost");
  const method = (init?.method ?? "GET").toUpperCase();
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
  server.calls.push({ method, path: url.pathname, params: url.searchParams, body });
  const byId = (id: number) => server.rows.find((e) => e.id === id)!;
  const kind = url.searchParams.get("kind") ?? "staff";

  switch (url.pathname) {
    case "/api/missed-payroll/employees": {
      if (kind === "production") server.rows = productionRows();
      const month = Number(url.searchParams.get("month"));
      return json({
        kind,
        month,
        year: 2026,
        periodLabel: month === 10 ? "October 2026" : "November 2026",
        monthStart: "2026-11-01",
        monthEnd: "2026-11-30",
        monthStarted: true,
        monthEnded: false,
        mainGenerated: true,
        mainFinalized: kind === "staff" && server.mainState !== "open",
        mainPaid: false,
        canEdit: server.canEdit,
        wholeCompany: server.wholeCompany,
        summary: summary(server.rows),
        categories: [
          { value: "not_generated", label: "Not generated" },
          { value: "no_salary", label: "Salary not fixed" },
          { value: "on_hold", label: "On hold" },
          { value: "new_joiner", label: "New joiners" },
          { value: "not_cleared", label: "Not cleared" },
          { value: "inactive", label: "Inactive" },
        ],
        departments: [{ id: 3, name: "ACCOUNTS" }],
        units: [{ id: 1, name: "Head Office" }],
        employees: server.rows,
        ...(kind === "staff"
          ? {
              mainState: server.mainState,
              movedFrom: Object.entries(LABEL).map(([value, label]) => ({ value, label })),
            }
          : {}),
      });
    }
    case "/api/missed-payroll/generate": {
      const generated: unknown[] = [];
      const skipped: unknown[] = [];
      for (const id of body!.employeeIds as number[]) {
        const r = byId(id);
        if (id === 124) {
          skipped.push({ ...who(r), reason: "No attendance in November 2026." });
          continue;
        }
        r.entry = entry("generated", { category: r.category, net: 20000, movedFrom: r.movedFrom });
        generated.push({ ...who(r), entryId: r.entry.id, net: 20000, gross: 21000 });
      }
      return json({ generated, skipped });
    }
    case "/api/missed-payroll/clear":
      return json(
        step(body!.employeeIds as number[], ["generated"], "cleared", "Only a generated payroll can be confirmed."),
      );
    case "/api/missed-payroll/unclear":
      return json(
        step(body!.employeeIds as number[], ["cleared"], "generated", "Only a confirmed payroll can go back."),
      );
    case "/api/missed-payroll/discard":
      return json(
        step(body!.employeeIds as number[], ["moved", "generated"], null, "Only moved or generated can be removed."),
      );
    case "/api/missed-payroll/done": {
      if (!server.wholeCompany) return json({ error: "Only a login for all units can do it." }, 403);
      const asked = body!.employeeIds as number[];
      const refusedHere = asked.filter((id) => server.refuseDone.has(id));
      const out = step(
        asked.filter((id) => !server.refuseDone.has(id)),
        ["cleared"],
        "done",
        "Confirm it first: only a confirmed payroll can be finalized.",
      );
      return json({
        done: out.done.map((id) => ({ entryId: id })),
        refused: [
          ...out.refused,
          ...refusedHere.map((id) => ({
            ...who(byId(id)),
            reason: "In This Month now: the regular payroll pays this employee. Remove them from Missed Payroll.",
          })),
        ],
      });
    }
    case "/api/missed-payroll/paid": {
      const asked = body!.employeeIds as number[];
      const out = step(asked, ["done"], "paid", "Only a finalized payroll can be marked paid.");
      let batch: MissedBatch | null = null;
      if (out.done.length > 0) {
        const n = server.batches.filter((b) => b.kind === kind).length + 1;
        const paidRows = server.rows.filter(
          (r) => asked.includes(r.id) && r.entry?.status === "paid" && !r.entry.batchId,
        );
        batch = batchOf(90 + n, `MPB-S-2026-11-00${n}`, "staff", paidRows.length, 0);
        for (const r of paidRows) {
          r.entry = { ...r.entry!, batchId: batch.id, batchCode: batch.code };
          batch.totalNet += r.entry.net ?? 0;
        }
        server.batches = [batch, ...server.batches];
      }
      return json({
        done: out.done.map((id) => ({ entryId: id })),
        refused: out.refused,
        notified: out.done.length,
        batch,
      });
    }
    case "/api/missed-payroll/batches":
      return json({
        kind,
        month: 11,
        year: 2026,
        batches: server.batches.filter((b) => b.kind === kind).map(withExports),
      });
    case "/api/missed-payroll/batch": {
      const b = server.batches.find((x) => x.id === Number(url.searchParams.get("id")));
      if (!b) return json({ error: "That payment batch is not in your list." }, 400);
      return json({
        ...withExports(b),
        entries: server.rows
          .filter((r) => r.entry?.batchId === b.id)
          .map((r) => ({
            entryId: r.entry!.id,
            employeeId: r.id,
            code: r.code,
            name: r.name,
            net: r.entry!.net,
            paidOn: r.entry!.paidOn,
            bankIssue: r.bankIssue,
          })),
        exports: server.exports[b.id] ?? [],
      });
    }
    case "/api/missed-payroll/entry": {
      const id = Number(url.searchParams.get("id"));
      const r = server.rows.find((x) => x.entry?.id === id)!;
      return json({
        entry: r.entry,
        employee: { id: r.id, code: r.code, name: r.name },
        kind: "staff",
        month: 11,
        year: 2026,
        periodStart: "2026-11-01",
        periodEnd: "2026-11-30",
        earnings: [
          {
            key: "gross",
            label: "Salary earned",
            note: "₹25,000 / 30 days x 28 days paid",
            amount: 23333.33,
            kind: "earning",
          },
        ],
        deductions: [{ key: "pf", label: "PF (12%)", note: null, amount: 900, kind: "deduction" }],
        statement: { present: 26, net: 23100, remarks: "", status: "GENERATED", category: "SKIPPED" },
        summary: {},
        days: [{ date: "2026-11-02", day: "Mon", status: "present", firstIn: "08:58", lastOut: "18:02" }],
        notes: null,
      });
    }
    case "/api/missed-payroll/bank-check": {
      const batchId = Number(url.searchParams.get("batch"));
      if (!batchId) return json({ error: "The bank file is made per payment batch." }, 400);
      const check: MissedBankCheck = { included: [], total: 0, leftOut: [] };
      for (const r of server.rows.filter((x) => x.entry?.batchId === batchId)) {
        check.included.push({ employeeId: r.id, code: r.code, name: r.name, amount: r.entry!.net ?? 0 });
        check.total += r.entry!.net ?? 0;
      }
      return json(check);
    }
    case "/api/missed-payroll/download/bank-file": {
      const batchId = Number(url.searchParams.get("batch"));
      if (!batchId) return json({ error: "The bank file is made per payment batch." }, 400);
      const b = server.batches.find((x) => x.id === batchId)!;
      const name = `Missed-Payroll-Staff-November-2026-${b.code}-Bank-File.xlsx`;
      server.exports[batchId] = [
        {
          id: 100 + (server.exports[batchId] ?? []).length,
          exportedAt: "2026-12-03T09:00:00Z",
          exportedBy: "Admin",
          fileName: name,
          rows: 1,
          total: b.totalNet,
        },
        ...(server.exports[batchId] ?? []),
      ];
      return file(name);
    }
    case "/api/missed-payroll/download/statement":
      return url.searchParams.get("fmt") === "pdf"
        ? new Response(new Blob(["%PDF"], { type: "application/pdf" }), {
            status: 200,
            headers: {
              "content-type": "application/pdf",
              "content-disposition": 'attachment; filename="Missed-Payroll-Staff-November-2026-Salary-Statement.pdf"',
            },
          })
        : file("Missed-Payroll-Staff-November-2026-Salary-Statement.xlsx");
    case "/api/missed-payroll/download/report":
      return file("Missed-Payroll-Staff-November-2026.xlsx");
    case "/api/attendance/employee-monthly":
      return json({
        employee: { id: 1, code: url.searchParams.get("code"), name: "SURYA M" },
        assignedShift: null,
        month: 11,
        year: 2026,
        attendanceMode: "strict",
        weeks: [
          {
            week: 1,
            days: [
              {
                date: "2026-11-02",
                day: "Mon",
                status: "present",
                isLate: false,
                isHalfShift: false,
                earlyLeave: false,
                shiftsEarned: "1.00",
                firstPunch: "08:58",
                lastPunch: "18:02",
                totalPunches: 2,
                source: "auto",
              },
              {
                date: "2026-11-03",
                day: "Tue",
                status: "absent",
                isLate: false,
                isHalfShift: false,
                earlyLeave: false,
                shiftsEarned: "0.00",
                totalPunches: 0,
                source: "auto",
              },
            ],
          },
        ],
        summary: {
          totalDays: 2,
          workingDays: 2,
          present: 1,
          halfShift: 0,
          absent: 1,
          onLeave: 0,
          holidays: 0,
          late: 0,
          totalShifts: "1.00",
          effectiveDays: "1.00",
        },
      });
    default:
      return json({ error: `no fake for ${url.pathname}` }, 500);
  }
}

// ── the page ─────────────────────────────────────────────────────────────────

let root: Root | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  nextEntryId = 500;
  server.rows = staffRows();
  server.canEdit = true;
  server.wholeCompany = true;
  server.mainState = "finalized";
  server.refuseDone = new Set();
  seedBatches();
  server.calls = [];
  h.user = { role: "hr", employeeId: null, isSuperAdmin: true };
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  window.history.replaceState(null, "", "/hr/missed-payroll?month=11&year=2026");
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.unstubAllGlobals();
});

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(MissedPayroll))));
  await waitFor(() => q("mp-table") !== null || q("mp-empty") !== null, "the list");
}

const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const must = (id: string): HTMLElement => {
  const el = q(id);
  if (!el) throw new Error(`no [data-testid="${id}"]; the page shows: ${text(document.body).slice(0, 600)}`);
  return el;
};
const click = (el: Element | null) => act(() => el!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const press = (el: Element, key: string) =>
  act(() => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
const settle = (ms = 0) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
async function waitFor(check: () => boolean, label = "the condition") {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await settle(5);
  }
  throw new Error(`timed out waiting for ${label}; the page shows: ${text(document.body).slice(0, 600)}`);
}
const calls = (path: string, method = "GET") =>
  server.calls.filter((c) => c.path === `/api/missed-payroll/${path}` && c.method === method);
const tick = (code: string) => click(must(`mp-select-${code}`));
const isDisabled = (id: string) => (must(id) as HTMLButtonElement).disabled;

const stageCount = (stage: string) => text(must(`mp-stage-${stage}-count`));
const isSelected = (stage: string) => must(`mp-stage-${stage}`).getAttribute("aria-selected") === "true";
const open = (search: string) =>
  window.history.replaceState(null, "", `/hr/missed-payroll?month=11&year=2026${search}`);
/** The table's rows, top to bottom, by employee code. */
const tableCodes = () =>
  Array.from(must("mp-table").querySelectorAll<HTMLElement>("[data-testid^='mp-row-']")).map((el) =>
    (el.dataset.testid ?? "").replace("mp-row-", ""),
  );
const waiting = (code: string) => must(`mp-row-${code}`).dataset.waiting === "true";

describe("the Missed Payroll page: staff stages", () => {
  it("lists everyone in Pending, the waiting ones first; the badges count who waits at each stage", async () => {
    await mount();
    expect(calls("employees")[0].params.get("kind")).toBe("staff");
    expect(isSelected("pending")).toBe(true);
    expect([
      stageCount("pending"),
      stageCount("generated"),
      stageCount("confirmed"),
      stageCount("finalized"),
      stageCount("paid"),
    ]).toEqual(["28", "1", "1", "1", "1"]);
    expect(text(must("mp-stage-head"))).toContain("Pending · 28 waiting to generate · 4 moved on");
    expect(text(must("mp-about"))).toContain("Paid separately");
    // the waiting ones first, then the ones that moved on (by how far they went)
    const codes = tableCodes();
    expect(codes.slice(0, 3)).toEqual(["30001", "30002", "30005"]);
    expect(codes.slice(-4)).toEqual(["30003", "30004", "30007", "30008"]);
    expect(text(must("mp-row-30001"))).toContain("Hold");
    expect(text(must("mp-row-30001"))).toContain("Salary on hold for November 2026");
    expect(text(must("mp-row-30001"))).toContain("Waiting to generate");
    expect(text(must("mp-row-30002"))).toContain("Not set");
    expect(waiting("30001")).toBe(true);
    // one that moved on: its status, its tick box off with why, and the way to its tab
    expect(waiting("30003")).toBe(false);
    expect(text(must("mp-status-30003"))).toBe("Generated");
    expect(text(must("mp-view-in-30003"))).toBe("View in Generated");
    expect((must("mp-select-30003") as HTMLButtonElement).disabled).toBe(true);
    expect(must("mp-select-30003-off").getAttribute("title")).toBe("Already moved on to Generated.");
    expect(text(must("mp-view-in-30007"))).toBe("View in Finalized");
    expect(q("mp-remove-30003")).toBeNull(); // nothing that changes it from an earlier tab
    expect(q("mp-figures-30003")).not.toBeNull();
    expect(q("mp-remove-30001")).not.toBeNull();
    expect(q("mp-view-in-30001")).toBeNull();
    expect(q("mp-banner-not-finalized")).toBeNull();
  });

  it("never lets a paid record be ticked, on any tab", async () => {
    await mount();
    expect((must("mp-select-30008") as HTMLButtonElement).disabled).toBe(true);
    expect(must("mp-select-30008-off").getAttribute("title")).toBe("Paid: a paid salary is never processed again.");
    expect(text(must("mp-view-in-30008"))).toBe("View in Paid");
    click(must("mp-stage-finalized"));
    await waitFor(() => isSelected("finalized"), "Finalized");
    expect((must("mp-select-30008") as HTMLButtonElement).disabled).toBe(true);
    expect((must("mp-select-30007") as HTMLButtonElement).disabled).toBe(false);
  });

  it("opens a stage from the address, turns an old status into its stage, and keeps the month", async () => {
    open("&st=done");
    await mount();
    expect(isSelected("finalized")).toBe(true);
    // Finalized: the finalized one waiting, the paid one after it; nobody still before Finalized
    expect(tableCodes()).toEqual(["30007", "30008"]);
    expect(text(must("mp-stage-head"))).toContain("Finalized · 1 waiting to be paid · 1 moved on · net ₹23,100");
    click(must("mp-stage-generated"));
    await waitFor(() => isSelected("generated"), "the Generated tab");
    expect(tableCodes()).toEqual(["30003", "30004", "30007", "30008"]);
    expect(window.location.search).toContain("stage=generated");
    expect(window.location.search).not.toContain("st=");

    click(must("ssc-period-prev"));
    await waitFor(() => calls("employees").some((c) => c.params.get("month") === "10"), "October");
    expect(window.location.search).toContain("month=10");
    expect(window.location.search).toContain("stage=generated");
  });

  it("View in <stage> opens that tab on that record, and it glows", async () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    await mount();
    click(must("mp-view-in-30004"));
    await waitFor(() => isSelected("confirmed"), "the Confirmed tab");
    expect(window.location.search).toContain("stage=confirmed");
    expect(window.location.search).toContain("focus=4");
    await waitFor(() => must("mp-row-30004").dataset.focused === "true", "the highlight");
    await waitFor(() => scrolled.mock.calls.length > 0, "the scroll");
    expect(waiting("30004")).toBe(true);
    scrolled.mockRestore();
  });

  it("View in opens the page of a long list the record is on", async () => {
    // 55 more generated: Generated lists 56 waiting (50 a page), then the ones that moved on
    for (let i = 0; i < 55; i++) {
      server.rows.push(moved(300 + i, "skipped", "generated"));
    }
    open("&page=2");
    await mount();
    click(must("mp-view-in-30354"));
    await waitFor(() => isSelected("generated"), "the Generated tab");
    expect(window.location.search).toContain("page=2");
    expect(window.location.search).toContain("focus=354");
    await waitFor(() => q("mp-row-30354")?.dataset.focused === "true", "the record on page 2");
  });

  it("filters a stage by the page people were moved from", async () => {
    open("&from=hold");
    await mount();
    expect(tableCodes()).toEqual(["30001", "30008"]);
    expect(text(must("mp-showing"))).toBe("Showing 1-2 of 2");
    expect(stageCount("paid")).toBe("1"); // 8 was moved from Hold too
    expect(stageCount("generated")).toBe("0");
  });

  it("Paid: no tick boxes and no bulk bar, only the export and the view actions", async () => {
    open("&stage=paid");
    await mount();
    expect(tableCodes()).toEqual(["30008"]);
    expect(text(must("mp-stage-head"))).toContain("Paid · 1 paid · net ₹23,100");
    expect(q("mp-select-30008")).toBeNull();
    expect(q("mp-select-all")).toBeNull();
    expect(q("mp-card-select-30008")).toBeNull();
    expect(q("mp-bulk-bar")).toBeNull();
    expect(q("mp-remove-30008")).toBeNull();
    expect(q("mp-view-in-30008")).toBeNull();
    expect(q("mp-figures-30008")).not.toBeNull();
    expect(q("mp-attendance-30008")).not.toBeNull();
    expect(isDisabled("mp-batch-export")).toBe(false);
  });

  it("Tick all picks only the rows waiting at the stage", async () => {
    open("&stage=generated");
    await mount();
    click(must("mp-select-all"));
    expect(text(must("mp-selected-count"))).toBe("1 selected");
    expect(must("mp-select-30003").getAttribute("data-state")).toBe("checked");
    expect(must("mp-select-30004").getAttribute("data-state")).toBe("unchecked");
  });

  it("offers only each stage's next steps on the ticked people", async () => {
    await mount();
    tick("30001");
    expect(text(must("mp-bulk-generate"))).toBe("Generate (1)");
    expect(text(must("mp-bulk-discard"))).toBe("Remove (1)");
    expect(q("mp-bulk-clear")).toBeNull();
    expect(q("mp-bulk-done")).toBeNull();

    click(must("mp-stage-generated"));
    await waitFor(() => isSelected("generated"), "Generated");
    expect(q("mp-bulk-bar")).toBeNull(); // the ticks belong to their stage
    tick("30003");
    expect(text(must("mp-bulk-generate"))).toBe("Generate again (1)");
    expect(text(must("mp-bulk-clear"))).toBe("Confirm (1)");
    expect(text(must("mp-bulk-discard"))).toBe("Remove (1)");
    expect(q("mp-bulk-done")).toBeNull();

    click(must("mp-stage-confirmed"));
    await waitFor(() => isSelected("confirmed"), "Confirmed");
    tick("30004");
    expect(text(must("mp-bulk-done"))).toBe("Finalize (1)");
    expect(text(must("mp-bulk-unclear"))).toBe("Undo confirm (1)");
    expect(q("mp-bulk-generate")).toBeNull();
    expect(q("mp-bulk-discard")).toBeNull();

    click(must("mp-stage-finalized"));
    await waitFor(() => isSelected("finalized"), "Finalized");
    tick("30007");
    expect(text(must("mp-bulk-paid"))).toBe("Mark as paid (1)");
    expect(q("mp-bulk-done")).toBeNull();
  });

  it("generates Pending in batches of 20; the generated people move on to Generated", async () => {
    await mount();
    click(must("mp-select-all"));
    expect(text(must("mp-selected-count"))).toBe("28 selected");
    expect(text(must("mp-bulk-generate"))).toBe("Generate (27)");
    click(must("mp-bulk-generate"));
    await waitFor(() => calls("generate", "POST").length === 2 && q("ssc-progress") === null, "the run");
    const batches = calls("generate", "POST").map((c) => (c.body!.employeeIds as number[]).length);
    expect(batches).toEqual([20, 7]);
    expect(calls("generate", "POST")[0].body).toMatchObject({ kind: "staff", month: 11, year: 2026 });
    // the no-salary one was never sent
    expect(calls("generate", "POST").flatMap((c) => c.body!.employeeIds as number[])).not.toContain(2);
    await waitFor(() => q("mp-result") !== null, "the skipped list");
    expect(text(must("mp-result"))).toContain("No attendance in November 2026.");
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "26 moved to Generated" }));
    // the refreshed list: still in Pending, but moved on (no tick, View in Generated), and nobody stays ticked
    await waitFor(() => q("mp-view-in-30001") !== null, "the generated rows move on");
    expect(text(must("mp-view-in-30001"))).toBe("View in Generated");
    expect((must("mp-select-30001") as HTMLButtonElement).disabled).toBe(true);
    expect(waiting("30124")).toBe(true);
    expect(stageCount("pending")).toBe("2");
    expect(stageCount("generated")).toBe("27");
    expect(text(must("mp-selected-count"))).toBe("2 selected");
  });

  it("confirms on Generated: the record moves on to Confirmed", async () => {
    open("&stage=generated");
    await mount();
    tick("30003");
    click(must("mp-bulk-clear"));
    await waitFor(() => calls("clear", "POST").length === 1, "the confirm");
    expect(calls("clear", "POST")[0].body!.employeeIds).toEqual([3]);
    await waitFor(() => q("mp-view-in-30003") !== null, "the row moves on");
    expect(text(must("mp-view-in-30003"))).toBe("View in Confirmed");
    expect(stageCount("confirmed")).toBe("2");
    expect(stageCount("generated")).toBe("0");
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "1 moved to Confirmed" }));
    // nobody waits, the moved-on ones stay listed: no empty state, the header says 0 waiting
    expect(q("mp-empty")).toBeNull();
    expect(text(must("mp-stage-head"))).toContain("Generated · 0 waiting to confirm · 4 moved on");
    expect(q("mp-bulk-bar")).toBeNull();
  });

  it("finalizes on Confirmed behind its dialog, showing the server's refusals", async () => {
    server.rows.find((r) => r.id === 3)!.entry!.status = "cleared";
    open("&stage=confirmed");
    await mount();
    tick("30003");
    tick("30004");
    server.refuseDone = new Set([4]);
    expect(text(must("mp-bulk-done"))).toBe("Finalize (2)");
    click(must("mp-bulk-done"));
    expect(text(must("mp-done-dialog"))).toContain("Finalize 2 salaries for November 2026?");
    expect(text(must("mp-done-dialog"))).toContain("never added to the November 2026 This Month list");
    expect(text(must("mp-done-dialog"))).toContain("cannot be undone here");
    expect(calls("done", "POST")).toHaveLength(0);
    click(must("mp-done-confirm"));
    await waitFor(() => calls("done", "POST").length === 1, "the finalize");
    expect(calls("done", "POST")[0].body!.employeeIds).toEqual([3, 4]);
    await waitFor(() => q("mp-result") !== null, "the refusals");
    expect(text(must("mp-result"))).toContain("1 employee not finalized");
    expect(text(must("mp-result"))).toContain("In This Month now");
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "1 moved to Finalized",
        description: expect.stringContaining("Paid separately"),
      }),
    );
    await waitFor(() => q("mp-view-in-30003") !== null, "3 moves on");
    expect(waiting("30004")).toBe(true);
    expect(stageCount("finalized")).toBe("2");
  });

  it("marks finalized people paid on the day picked, never a future one; they move on to Paid", async () => {
    open("&stage=finalized");
    await mount();
    tick("30007");
    click(must("mp-bulk-paid"));
    expect(text(must("mp-paid-dialog"))).toContain("Each employee gets the salary-paid notification once.");
    const input = must("mp-paid-on") as HTMLInputElement;
    expect(input.value).toBe(todayIso());
    const setValue = (v: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, v);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    setValue("2999-01-01");
    expect(text(must("mp-paid-on-help"))).toContain("cannot be in the future");
    expect(isDisabled("mp-paid-confirm")).toBe(true);
    const yesterday = todayIso(new Date(Date.now() - 86_400_000));
    setValue(yesterday);
    click(must("mp-paid-confirm"));
    await waitFor(() => calls("paid", "POST").length === 1, "the paid");
    expect(calls("paid", "POST")[0].body).toEqual({
      kind: "staff",
      month: 11,
      year: 2026,
      employeeIds: [7],
      paidOn: yesterday,
    });
    await waitFor(() => q("mp-view-in-30007") !== null, "the row moves on");
    expect(text(must("mp-view-in-30007"))).toBe("View in Paid");
    expect((must("mp-select-30007") as HTMLButtonElement).disabled).toBe(true);
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "1 moved to Paid · batch MPB-S-2026-11-002",
        description: "1 salary-paid notification on the way",
      }),
    );
    expect(stageCount("paid")).toBe("2");
    expect(text(must("mp-stage-head"))).toContain("Finalized · 0 waiting to be paid · 2 moved on");
    // the toast names the new payment batch; View batch opens Paid on it
    const toastArgs = h.toast.mock.calls.find((c) => String(c[0].title).includes("moved to Paid"))![0];
    expect(toastArgs.title).toBe("1 moved to Paid · batch MPB-S-2026-11-002");
    act(() => toastArgs.action.props.onClick());
    await waitFor(() => isSelected("paid"), "the Paid tab");
    expect(window.location.search).toContain("stage=paid");
    expect(window.location.search).toContain("batch=92");
    await waitFor(() => q("mp-batch-card") !== null, "the new batch");
    expect(text(must("mp-batch-code"))).toBe("MPB-S-2026-11-002");
    expect(tableCodes()).toEqual(["30007"]);
  });

  it("removes someone from Missed Payroll, back to their Staff Payroll page", async () => {
    await mount();
    click(must("mp-remove-30001"));
    expect(text(must("mp-remove-dialog"))).toContain("Remove 1 employee from Missed Payroll?");
    expect(text(must("mp-remove-dialog"))).toContain("go back to their Staff Payroll page");
    click(must("mp-remove-confirm"));
    await waitFor(() => calls("discard", "POST").length === 1, "the remove");
    expect(calls("discard", "POST")[0].body).toEqual({ kind: "staff", month: 11, year: 2026, employeeIds: [1] });
    await waitFor(() => q("mp-row-30001") === null, "the row gone");
    expect(stageCount("pending")).toBe("27");
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "1 removed from Missed Payroll (back on their Staff Payroll page)" }),
    );
  });

  it("a login for one unit can confirm, but not finalize or mark paid", async () => {
    server.wholeCompany = false;
    open("&stage=confirmed");
    await mount();
    expect(text(must("mp-banner-unit"))).toContain("only a login for all units");
    tick("30004");
    expect(isDisabled("mp-bulk-done")).toBe(true);
    expect(isDisabled("mp-bulk-unclear")).toBe(false);
    expect(must("mp-bulk-done").getAttribute("aria-label")).toContain("only a login for all units");
  });

  it("exports only the rows AT the stage, the ticked ones among them; never a bank file outside Paid", async () => {
    open("&stage=generated");
    await mount();
    press(must("mp-export"), "Enter");
    expect(q("mp-export-bank")).toBeNull();
    expect(text(must("mp-export-report"))).toBe("Missed Payroll statement (Excel)");
    click(must("mp-export-report"));
    await waitFor(() => h.saved.mock.calls.length === 1, "the statement");
    // Generated lists 3 (waiting), 4, 7 and 8 (moved on): only 3 is exported
    const asked = calls("download/report")[0].params;
    expect([asked.get("ids"), asked.get("stage"), asked.get("kind")]).toEqual(["3", "generated", "staff"]);

    click(must("mp-stage-finalized"));
    await waitFor(() => isSelected("finalized"), "Finalized");
    tick("30007");
    expect(text(must("mp-export"))).toContain("Export (1 selected)");
    press(must("mp-export"), "Enter");
    expect(q("mp-export-bank")).toBeNull();
    click(must("mp-export-statement-pdf"));
    await waitFor(() => calls("download/statement").length === 1, "the salary statement");
    const pdf = calls("download/statement")[0].params;
    expect([pdf.get("ids"), pdf.get("stage"), pdf.get("fmt")]).toEqual(["7", "finalized", "pdf"]);
  });

  it("Pending's export is off: nothing is worked out there yet", async () => {
    await mount();
    expect(isDisabled("mp-export")).toBe(true);
    expect(must("mp-export-wrap").getAttribute("title")).toBe("Nothing worked out yet: generate first.");
  });

  it("Paid: the batch picker, All paid with its statements only, every row with its batch code", async () => {
    open("&stage=paid");
    await mount();
    expect(text(must("mp-batch"))).toContain("All paid");
    expect(text(must("mp-batch-of-30008"))).toBe("MPB-S-2026-11-001");
    expect(text(must("mp-batch-all"))).toContain("All paid in November 2026: 1 employee");
    expect(q("mp-export")).toBeNull(); // Paid's exports live in the batch card
    press(must("mp-batch-export"), "Enter");
    expect(q("mp-batch-export-bank")).toBeNull();
    expect(text(must("mp-batch-export-bank-hint"))).toContain("made per payment batch");
    click(must("mp-batch-export-report"));
    await waitFor(() => h.saved.mock.calls.length === 1, "the statement");
    const asked = calls("download/report")[0].params;
    expect([asked.get("ids"), asked.get("stage")]).toEqual(["8", "paid"]);
  });

  it("a payment batch: its summary, its exports, its bank file (checked first) and the download history", async () => {
    open("&stage=paid&batch=81");
    await mount();
    await waitFor(() => q("mp-batch-card") !== null, "the batch card");
    expect(text(must("mp-batch-code"))).toBe("MPB-S-2026-11-001");
    expect(text(must("mp-batch-count"))).toBe("1");
    expect(text(must("mp-batch-total"))).toBe("₹23,100.00");
    expect(text(must("mp-batch-created"))).toContain("by Meena");
    expect(text(must("mp-batch-downloads"))).toBe("downloaded 1 time");
    click(must("mp-batch-history-toggle"));
    expect(document.querySelectorAll("[data-testid='mp-batch-history-row']")).toHaveLength(1);
    // the statements of exactly this batch
    press(must("mp-batch-export"), "Enter");
    click(must("mp-batch-export-statement-xlsx"));
    await waitFor(() => h.saved.mock.calls.length === 1 && !isDisabled("mp-batch-export"), "the batch statement");
    expect(calls("download/statement")[0].params.get("batch")).toBe("81");
    expect(calls("download/statement")[0].params.get("ids")).toBeNull();
    // its bank file: checked first, then downloaded; the history grows, nothing else changes
    press(must("mp-batch-export"), "Enter");
    click(must("mp-batch-export-bank"));
    await waitFor(() => q("mp-bank-review") !== null, "the bank check");
    expect(calls("bank-check")[0].params.get("batch")).toBe("81");
    expect(text(must("mp-bank-review"))).toContain("Bank file of batch MPB-S-2026-11-001");
    expect(text(must("mp-bank-included"))).toContain("1 employee will be paid by bank transfer");
    click(must("mp-bank-confirm"));
    await waitFor(() => calls("download/bank-file").length === 1, "the bank file");
    expect(calls("download/bank-file")[0].params.get("batch")).toBe("81");
    await waitFor(() => text(q("mp-batch-downloads")) === "downloaded 2 times", "the history");
    expect(h.saved.mock.calls.at(-1)![1]).toBe("Missed-Payroll-Staff-November-2026-MPB-S-2026-11-001-Bank-File.xlsx");
    expect(server.batches.filter((b) => b.kind === "staff")).toHaveLength(1); // no new batch
  });

  it("shows a person's figures in a sheet", async () => {
    open("&stage=generated");
    await mount();
    click(must("mp-figures-30003"));
    await waitFor(() => q("mp-figures-body") !== null, "the figures");
    expect(text(must("mp-figures-earnings"))).toContain("Salary earned");
    expect(text(must("mp-figures-deductions"))).toContain("PF (12%)");
    expect(text(must("mp-figures-total-net"))).toContain("₹23,100");
    expect(text(must("mp-figures"))).toContain("Skipped");
    expect(text(must("mp-figures-trail"))).toContain("Moved from Skipped");
    expect(q("mp-figures-generate")).not.toBeNull();
  });

  it("opens the month's attendance in the page and the HRMS's editor for a picked day", async () => {
    open("&stage=generated");
    await mount();
    click(must("mp-attendance-30003"));
    await waitFor(() => q("mp-calendar") !== null, "the calendar");
    const asked = server.calls.find((c) => c.path === "/api/attendance/employee-monthly")!;
    expect(asked.params.get("code")).toBe("30003");
    expect(asked.params.get("month")).toBe("11");
    expect(text(must("mp-attendance-note"))).toContain("Department Head approves it first, then HR");
    expect(text(must("mp-attendance-regenerate"))).toContain("press Generate again");
    click(must("mp-day-2026-11-03"));
    expect(text(must("stub-day-edit"))).toBe("edit 3 2026-11-03");
  });

  it("says nobody was moved and points to the Staff Payroll's Hold page", async () => {
    server.rows = [];
    await mount();
    expect(text(must("mp-empty"))).toContain("Nobody was moved here for November 2026.");
    expect(text(must("mp-empty"))).toContain("Hold / New Joiners / Skipped / Not Included once the month is finalized");
    expect(must("mp-empty-staff-payroll").getAttribute("href")).toBe("/hr/payroll?view=hold&month=11&year=2026");
  });

  it("an empty Paid tab says nobody is paid yet", async () => {
    server.rows = server.rows.filter((r) => r.entry?.status !== "paid");
    open("&stage=paid");
    await mount();
    expect(text(must("mp-empty"))).toContain("Nobody paid yet for November 2026.");
    expect(text(must("mp-empty"))).toContain("Mark finalized salaries as paid in Finalized");
  });

  it("says when the month is not finalized yet", async () => {
    server.rows = [];
    server.mainState = "confirmed";
    await mount();
    expect(text(must("mp-banner-not-finalized"))).toContain(
      "November 2026 is not finalized on the Staff Payroll yet (confirmed, waiting for Finalize)",
    );
  });

  it("a view-only login can look and download, but not change anything", async () => {
    h.user = { role: "hr", employeeId: null, permissions: { missed_payroll: "view" } };
    server.canEdit = false;
    await mount();
    expect(q("mp-generate-30001")).toBeNull();
    expect(q("mp-remove-30001")).toBeNull();
    tick("30001");
    expect(isDisabled("mp-bulk-generate")).toBe(true);
    expect(must("mp-bulk-generate").getAttribute("aria-label")).toContain("Needs edit rights");
    // downloading needs view rights only
    click(must("mp-stage-generated"));
    await waitFor(() => isSelected("generated"), "Generated");
    expect(isDisabled("mp-export")).toBe(false);
  });
});

describe("the Missed Payroll page: production stages", () => {
  it("opens the Production tab from the address: Pending lists everyone, the days no payroll pays", async () => {
    open("&tab=production");
    await mount();
    expect(calls("employees")[0].params.get("kind")).toBe("production");
    expect(isSelected("pending")).toBe(true);
    expect([stageCount("pending"), stageCount("generated"), stageCount("paid")]).toEqual(["1", "1", "1"]);
    expect(text(must("mp-table"))).toContain("Days to pay");
    expect(text(must("mp-row-30201"))).toContain("17 Nov - 30 Nov");
    expect(text(must("mp-row-30201"))).toContain("14 days · worked 5");
    expect(text(must("mp-row-30201"))).toContain("/ shift");
    expect(text(must("mp-banner-not-ended"))).toContain("production pay is worked out only once the month has ended");
    expect(text(must("mp-view"))).toContain("Missed (3)");
    expect(text(must("mp-stage-head"))).toContain("Pending · 1 waiting to generate · 2 moved on");
    // waiting, but it cannot be generated before the month ends: the tick box is off, with why
    expect((must("mp-select-30201") as HTMLButtonElement).disabled).toBe(true);
    expect(must("mp-select-30201-off").getAttribute("title")).toContain("has not ended yet");
    expect(tableCodes()).toEqual(["30201", "30202", "30203"]);
    expect(text(must("mp-view-in-30202"))).toBe("View in Generated");
    expect(q("mp-generate-30202")).toBeNull();
  });

  it("groups its entries by stage: Generated offers its next steps, Paid has no tick boxes", async () => {
    open("&tab=production&stage=generated");
    await mount();
    expect(q("mp-view")).toBeNull(); // Pending's view chooser lives in Pending only
    expect(tableCodes()).toEqual(["30202", "30203"]);
    click(must("mp-select-all"));
    expect(text(must("mp-selected-count"))).toBe("1 selected");
    expect(text(must("mp-bulk-generate"))).toBe("Generate again (1)");
    expect(text(must("mp-bulk-clear"))).toBe("Confirm (1)");
    expect(text(must("mp-bulk-discard"))).toBe("Remove figures (1)");
    expect((must("mp-select-30203") as HTMLButtonElement).disabled).toBe(true);
    click(must("mp-stage-paid"));
    await waitFor(() => isSelected("paid"), "Paid");
    expect(q("mp-select-30203")).toBeNull();
    expect(q("mp-select-all")).toBeNull();
    expect(q("mp-bulk-bar")).toBeNull();
    // the same payment batches as Staff
    expect(text(must("mp-batch"))).toContain("All paid");
    expect(text(must("mp-batch-of-30203"))).toBe("MPB-P-2026-11-001");
    await waitFor(() => calls("batches").some((c) => c.params.get("kind") === "production"), "the batches");
  });

  it("switching tabs keeps the month and starts the other tab on Pending", async () => {
    open("&stage=finalized&from=hold");
    await mount();
    click(must("mp-tab-production").closest("button"));
    await waitFor(() => calls("employees").some((c) => c.params.get("kind") === "production"), "production");
    expect(window.location.search).toContain("tab=production");
    expect(window.location.search).toContain("month=11");
    expect(window.location.search).not.toContain("stage=");
    expect(window.location.search).not.toContain("from=");
  });
});
