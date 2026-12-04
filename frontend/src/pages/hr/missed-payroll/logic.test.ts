import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api-client/custom-fetch";
import {
  MissedPayrollDownloadError,
  type MissedEntry,
  type MissedRow,
  type MissedStatus,
} from "@/lib/api-client/custom-hooks/missed-payroll";
import {
  NO_FILTERS,
  STAGE_ACTIONS,
  URL_DEFAULTS,
  WHOLE_COMPANY_ONLY,
  actionBlock,
  actionLabel,
  actionSplit,
  canTick,
  categoryCounts,
  categoryLabels,
  departmentOptions,
  eligible,
  errorText,
  fallbackFileName,
  filtersActive,
  filtersFromUrl,
  filtersToUrl,
  fromCounts,
  generateWording,
  leftOutByReason,
  mergeGenerate,
  monthWeeks,
  movedFromLabel,
  netOf,
  batchFromUrl,
  batchLabel,
  batchToUrl,
  exportBlock,
  inBatch,
  stageExportRows,
  pageOfRow,
  paidOnProblem,
  payrollLink,
  profileEditPath,
  regenerateNote,
  reportTitle,
  rightsBlock,
  selectionBlock,
  stageEmptyInfo,
  stageHeadFacts,
  stageNextStep,
  stageOf,
  stageRows,
  stageToUrl,
  stageTotals,
  staffPayrollPagePath,
  stateFromUrl,
  statusLabel,
  statusWording,
  tickBlock,
  tickable,
  todayIso,
  viewCounts,
  withFigures,
  type Rights,
} from "./logic";

const entry = (status: MissedStatus, over: Partial<MissedEntry> = {}): MissedEntry => ({
  id: 900,
  status,
  category: "not_generated",
  gross: status === "moved" ? null : 24000,
  deductions: status === "moved" ? null : 900,
  net: status === "moved" ? null : 23100,
  payRanges: [],
  payDays: 0,
  replacesPayrollId: null,
  payrollId: status === "done" || status === "paid" ? 77 : null,
  generatedAt: status === "moved" ? null : "2026-11-23T10:00:00+05:30",
  generatedBy: "Admin",
  clearedAt: null,
  clearedBy: null,
  doneAt: null,
  doneBy: null,
  paidAt: null,
  paidBy: null,
  paidOn: null,
  ...over,
});

const row = (id: number, over: Partial<MissedRow> = {}): MissedRow => ({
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
  reason: "No payroll for November 2026.",
  detail: null,
  payroll: null,
  entry: null,
  canGenerate: true,
  cannotGenerate: null,
  payDays: null,
  ...over,
});

/** Production: the automatic list (no entry = Pending), and entries in each later stage. */
const PROD: MissedRow[] = [
  row(1),
  row(2, { category: "no_salary", salary: null, canGenerate: false, cannotGenerate: "Set the salary first." }),
  row(3, { category: "on_hold", entry: entry("generated", { id: 903, category: "on_hold" }) }),
  row(4, { category: "new_joiner", entry: entry("cleared", { id: 904, category: "new_joiner" }), canGenerate: false }),
  row(5, { category: "inactive", status: "inactive", department: "STITCHING", branchId: 2 }),
  row(6, { category: "not_cleared", canGenerate: false, payroll: { id: 41 } as MissedRow["payroll"] }),
  row(7, { entry: entry("done", { id: 907 }), canGenerate: false }),
  row(8, { entry: entry("paid", { id: 908 }), canGenerate: false }),
  // generated while active, inactive since: in Generated, never in Pending
  row(9, { status: "inactive", category: "inactive", entry: entry("generated", { id: 909 }) }),
];

/** Staff: only the people moved here, each from a Staff Payroll page. */
const moved = (id: number, from: MissedRow["movedFrom"], status: MissedStatus, over: Partial<MissedRow> = {}) =>
  row(id, {
    movedFrom: from,
    movedFromLabel: null,
    movedAt: "2026-12-03T10:00:00+05:30",
    movedBy: "Meena",
    canGenerate: status === "moved" || status === "generated",
    entry: entry(status, { id: 700 + id }),
    ...over,
  });

const STAFF: MissedRow[] = [
  moved(11, "hold", "moved", { category: "on_hold" }),
  moved(12, "skipped", "generated"),
  moved(13, "new_joiners", "cleared", { category: "new_joiner", department: "STITCHING" }),
  moved(14, "not_included", "done", { category: "inactive", status: "inactive" }),
  moved(15, "skipped", "paid"),
  moved(16, "skipped", "moved", {
    category: "no_salary",
    salary: null,
    canGenerate: false,
    cannotGenerate: "Set the monthly salary on the employee's profile first.",
  }),
];

const ALL_RIGHTS: Rights = { canEdit: true, wholeCompany: true, mayClear: true, mayDone: true, mayPay: true };
const ids = (rows: readonly MissedRow[]) => rows.map((r) => r.id);

describe("the address", () => {
  it("reads the tab, the stage, production's view and reason and the moved-from page; Pending by default", () => {
    expect(stateFromUrl(URL_DEFAULTS)).toEqual({
      kind: "staff",
      stage: "pending",
      view: "missed",
      category: "all",
      from: "all",
    });
    expect(stateFromUrl({ ...URL_DEFAULTS, tab: "production", stage: "confirmed", cat: "on_hold" })).toMatchObject({
      kind: "production",
      stage: "confirmed",
      category: "on_hold",
    });
    expect(stateFromUrl({ tab: "weekly", stage: "x", view: "x", cat: "inactive", from: "nowhere" })).toEqual({
      kind: "staff",
      stage: "pending",
      view: "missed",
      category: "all",
      from: "all",
    });
  });

  it("turns an old status in the address into its stage, and a stage in the address wins", () => {
    expect(stateFromUrl({ ...URL_DEFAULTS, st: "done" }).stage).toBe("finalized");
    expect(stateFromUrl({ ...URL_DEFAULTS, st: "cleared" }).stage).toBe("confirmed");
    expect(stateFromUrl({ ...URL_DEFAULTS, st: "moved" }).stage).toBe("pending");
    expect(stateFromUrl({ ...URL_DEFAULTS, st: "paid" }).stage).toBe("paid");
    expect(stateFromUrl({ st: "generated" }).stage).toBe("generated");
    expect(stateFromUrl({ ...URL_DEFAULTS, stage: "paid", st: "generated" }).stage).toBe("paid");
    // production's old Processed view
    expect(stateFromUrl({ ...URL_DEFAULTS, tab: "production", view: "processed" }).stage).toBe("generated");
    // a stage tab drops the old status and goes back to page 1
    expect(stageToUrl("finalized")).toEqual({ stage: "finalized", st: "all", page: "1", focus: "", batch: "all" });
  });

  it("keeps the filters in the address and goes back to page 1 when they change", () => {
    expect(filtersFromUrl({ q: "surya", dept: "ACCOUNTS", unit: "2" })).toEqual({
      search: "surya",
      department: "ACCOUNTS",
      unit: "2",
    });
    expect(filtersFromUrl({})).toEqual(NO_FILTERS);
    expect(filtersToUrl({ department: "ACCOUNTS" })).toEqual({ page: "1", dept: "ACCOUNTS" });
    expect(filtersActive(NO_FILTERS)).toBe(false);
    expect(filtersActive({ ...NO_FILTERS, search: "  " })).toBe(false);
    expect(filtersActive({ ...NO_FILTERS, unit: "2" })).toBe(true);
  });
});

describe("the stages", () => {
  it("puts each record in its stage: moved and no entry are Pending, cleared Confirmed, done Finalized", () => {
    expect(STAFF.map(stageOf)).toEqual(["pending", "generated", "confirmed", "finalized", "paid", "pending"]);
    expect(PROD.map(stageOf)).toEqual([
      "pending",
      "pending",
      "generated",
      "confirmed",
      "pending",
      "pending",
      "finalized",
      "paid",
      "generated",
    ]);
    expect(statusLabel("moved")).toBe("Waiting to generate");
    expect(statusLabel("cleared")).toBe("Confirmed");
    expect(statusLabel("done")).toBe("Finalized");
  });

  it("lists in a staff tab everyone who reached its stage: the waiting ones first, then the ones that moved on", () => {
    const n = { filters: NO_FILTERS };
    // Pending: everyone moved here, whatever their status
    expect(ids(stageRows(STAFF, "staff", "pending", n))).toEqual([11, 16, 12, 13, 14, 15]);
    expect(ids(stageRows(STAFF, "staff", "generated", n))).toEqual([12, 13, 14, 15]);
    expect(ids(stageRows(STAFF, "staff", "confirmed", n))).toEqual([13, 14, 15]);
    expect(ids(stageRows(STAFF, "staff", "finalized", n))).toEqual([14, 15]);
    // Paid: only the paid; never a record still before the tab's stage
    expect(ids(stageRows(STAFF, "staff", "paid", n))).toEqual([15]);
    expect(ids(stageRows(STAFF, "staff", "pending", { ...n, from: "skipped" }))).toEqual([16, 12, 15]);
    expect(
      ids(stageRows(STAFF, "staff", "confirmed", { filters: { ...NO_FILTERS, department: "stitching" } })),
    ).toEqual([13]);
    // a staff row without an entry is never listed
    expect(stageRows([row(1)], "staff", "pending", n)).toEqual([]);
  });

  it("lists production's Pending by view and reason (its entries too), and its later stages whatever the reason", () => {
    const n = { filters: NO_FILTERS };
    expect(ids(stageRows(PROD, "production", "pending", n))).toEqual([1, 2, 3, 4, 7, 8]);
    expect(ids(stageRows(PROD, "production", "pending", { ...n, view: "inactive" }))).toEqual([5, 9]);
    expect(ids(stageRows(PROD, "production", "pending", { ...n, view: "not_cleared" }))).toEqual([6]);
    expect(ids(stageRows(PROD, "production", "pending", { ...n, category: "no_salary" }))).toEqual([2]);
    expect(ids(stageRows(PROD, "production", "generated", n))).toEqual([3, 9, 4, 7, 8]);
    expect(ids(stageRows(PROD, "production", "generated", { filters: { ...NO_FILTERS, search: "30009" } }))).toEqual([
      9,
    ]);
    expect(ids(stageRows(PROD, "production", "paid", n))).toEqual([8]);
    // the "Which list" select counts what each view lists in Pending (everyone in it)
    expect(viewCounts(PROD, NO_FILTERS)).toEqual({ missed: 6, inactive: 2, not_cleared: 1 });
    expect(categoryCounts(PROD, NO_FILTERS)).toEqual({
      all: 6,
      not_generated: 3,
      no_salary: 1,
      on_hold: 1,
      new_joiner: 1,
    });
  });

  it("says how many wait at the stage, how many moved on and the waiting ones' net; finds a record's page", () => {
    expect(stageHeadFacts(stageRows(STAFF, "staff", "generated", { filters: NO_FILTERS }), "generated")).toEqual({
      waiting: 1,
      movedOn: 3,
      net: 23100,
    });
    expect(stageHeadFacts(stageRows(STAFF, "staff", "pending", { filters: NO_FILTERS }), "pending")).toEqual({
      waiting: 2,
      movedOn: 4,
      net: 0,
    });
    const many = Array.from({ length: 120 }, (_, i) => ({ id: i + 1 }));
    expect(pageOfRow(many, 1, 50)).toBe(1);
    expect(pageOfRow(many, 51, 50)).toBe(2);
    expect(pageOfRow(many, 120, 50)).toBe(3);
    expect(pageOfRow(many, 999, 50)).toBe(1);
  });

  it("counts every stage and its net under the filters and the moved-from page", () => {
    const staff = stageTotals(STAFF, "staff", { filters: NO_FILTERS });
    expect(Object.fromEntries(Object.entries(staff).map(([k, v]) => [k, v.count]))).toEqual({
      pending: 2,
      generated: 1,
      confirmed: 1,
      finalized: 1,
      paid: 1,
    });
    expect(staff.generated.net).toBe(23100);
    expect(staff.pending.net).toBe(0);
    expect(stageTotals(STAFF, "staff", { filters: NO_FILTERS, from: "skipped" }).pending.count).toBe(1);
    const prod = stageTotals(PROD, "production", { filters: NO_FILTERS });
    expect([prod.pending.count, prod.generated.count, prod.paid.count]).toEqual([4, 2, 1]);
    // the moved-from select counts the rows its tab lists: Pending lists everyone (6), Paid only the paid one
    expect(fromCounts(STAFF, NO_FILTERS, "pending")).toEqual({
      all: 6,
      hold: 1,
      new_joiners: 1,
      skipped: 3,
      not_included: 1,
    });
    expect(fromCounts(STAFF, NO_FILTERS, "paid")).toEqual({
      all: 1,
      hold: 0,
      new_joiners: 0,
      skipped: 1,
      not_included: 0,
    });
    expect(netOf([STAFF[1], STAFF[2]])).toBe(46200);
    expect(movedFromLabel(STAFF[2])).toBe("New Joiners");
  });

  it("offers each department name once, sorted, and takes the server's category labels", () => {
    expect(
      departmentOptions([{ name: "STITCHING" }, { name: "ACCOUNTS" }, { name: "accounts" }, { name: " " }]).map(
        (o) => o.value,
      ),
    ).toEqual(["ACCOUNTS", "STITCHING"]);
    const labels = categoryLabels([{ value: "no_salary", label: "No salary" }]);
    expect(labels.no_salary).toBe("No salary");
    expect(labels.on_hold).toBe("On hold");
  });
});

describe("ticks and actions", () => {
  it("ticks only the rows waiting at the tab's stage; one that moved on or is paid says why not", () => {
    expect(tickBlock(STAFF[0], "staff", "pending")).toBeNull();
    expect(tickBlock(STAFF[1], "staff", "pending")).toBe("Already moved on to Generated.");
    expect(tickBlock(STAFF[2], "staff", "generated")).toBe("Already moved on to Confirmed.");
    expect(tickBlock(STAFF[1], "staff", "generated")).toBeNull();
    expect(tickBlock(STAFF[4], "staff", "pending")).toMatch(/^Paid/);
    expect(tickBlock(STAFF[4], "staff", "paid")).toMatch(/^Paid/);
    // waiting, but nothing to do: production can't generate it yet
    expect(tickBlock(PROD[1], "production", "pending")).toBe("Set the salary first.");
    expect(tickBlock(PROD[5], "production", "pending")).toMatch(/Nothing can be done/);
    const tabs = ["pending", "generated", "confirmed", "finalized", "paid"] as const;
    for (const tab of tabs) {
      expect(STAFF.filter((r) => tickable(r, "staff", tab)).map((r) => r.id)).toEqual(
        { pending: [11, 16], generated: [12], confirmed: [13], finalized: [14], paid: [] }[tab],
      );
    }
    // the paid one is selectable on no tab
    expect(tabs.some((tab) => tickable(STAFF[4], "staff", tab))).toBe(false);
  });

  it("never ticks a paid record; ticks only rows a next step of their stage can take", () => {
    expect(STAFF.filter((r) => canTick(r, "staff")).map((r) => r.id)).toEqual([11, 12, 13, 14, 16]);
    // production: a pending row that cannot be generated (no salary, Not cleared) is not ticked either
    expect(PROD.filter((r) => canTick(r, "production")).map((r) => r.id)).toEqual([1, 3, 4, 5, 7, 9]);
    expect(canTick(row(1, { entry: entry("paid"), canGenerate: true }), "staff")).toBe(false);
  });

  it("offers only each stage's next steps", () => {
    expect(STAGE_ACTIONS.staff.pending).toEqual(["generate", "discard"]);
    expect(STAGE_ACTIONS.staff.generated).toEqual(["generate", "clear", "discard"]);
    expect(STAGE_ACTIONS.staff.confirmed).toEqual(["done", "unclear"]);
    expect(STAGE_ACTIONS.staff.finalized).toEqual(["paid"]);
    expect(STAGE_ACTIONS.staff.paid).toEqual([]);
    expect(STAGE_ACTIONS.production.pending).toEqual(["generate"]);
    expect(STAGE_ACTIONS.production.paid).toEqual([]);
    expect(actionLabel("generate", "pending")).toBe("Generate");
    expect(actionLabel("generate", "generated")).toBe("Generate again");
    expect(actionLabel("clear")).toBe("Confirm");
    expect(actionLabel("unclear")).toBe("Undo confirm");
    expect(actionLabel("done")).toBe("Finalize");
    expect(actionLabel("paid")).toBe("Mark as paid");
    expect(actionLabel("discard", "generated", "production")).toBe("Remove figures");
  });

  it("takes only the rows each action may take", () => {
    const staff = actionSplit(STAFF, "staff");
    expect(ids(staff.generate!)).toEqual([11, 12]);
    expect(ids(staff.clear!)).toEqual([12]);
    expect(ids(staff.unclear!)).toEqual([13]);
    expect(ids(staff.discard!)).toEqual([11, 12, 16]);
    expect(ids(staff.done!)).toEqual([13]);
    expect(ids(staff.paid!)).toEqual([14]);
    expect(ids(eligible(PROD, "discard", "production"))).toEqual([3, 9]);
    expect(eligible([row(2, { canGenerate: false })], "generate", "production")).toEqual([]);
    expect(Object.keys(actionSplit(STAFF, "staff", ["paid"]))).toEqual(["paid"]);
    // someone only moved has no figures: never in a file
    expect(ids(withFigures(STAFF))).toEqual([12, 13, 14, 15]);
  });

  it("says why this login may not run an action", () => {
    expect(rightsBlock("generate", ALL_RIGHTS)).toBeNull();
    expect(rightsBlock("clear", { ...ALL_RIGHTS, canEdit: false })).toMatch(/edit rights/);
    expect(rightsBlock("done", { ...ALL_RIGHTS, wholeCompany: false })).toBe(WHOLE_COMPANY_ONLY);
    expect(rightsBlock("paid", { ...ALL_RIGHTS, wholeCompany: false })).toBe(WHOLE_COMPANY_ONLY);
    // a unit login may still generate and confirm
    expect(rightsBlock("clear", { ...ALL_RIGHTS, wholeCompany: false })).toBeNull();
    expect(rightsBlock("clear", { ...ALL_RIGHTS, mayClear: false })).toMatch(/may not confirm/);
    expect(rightsBlock("done", { ...ALL_RIGHTS, mayDone: false })).toMatch(/finalize/);
    expect(rightsBlock("paid", { ...ALL_RIGHTS, mayPay: false })).toMatch(/paid/);
  });

  it("says why none of the ticked rows can take an action", () => {
    expect(selectionBlock("done", [STAFF[1]], "staff")).toBe(
      "Only confirmed entries can be finalized: none of the selected is confirmed.",
    );
    expect(selectionBlock("discard", [STAFF[2]], "staff")).toMatch(/waiting to generate or generated can be removed/);
    expect(selectionBlock("discard", [PROD[3]], "production")).toMatch(/Only generated \(not confirmed\) figures/);
    expect(selectionBlock("paid", [STAFF[3]], "staff")).toBeNull();
    expect(selectionBlock("generate", [STAFF[5]], "staff")).toMatch(/Set the monthly salary/);
    // rights first
    expect(actionBlock("done", [STAFF[2]], { ...ALL_RIGHTS, wholeCompany: false }, "staff")).toBe(WHOLE_COMPANY_ONLY);
    expect(actionBlock("done", [STAFF[2]], ALL_RIGHTS, "staff")).toBeNull();
  });
});

describe("the wording", () => {
  it("tells where a Generate moved them", () => {
    const one = {
      generated: [{ employeeId: 1, employeeCode: "30001", name: "A", entryId: 1, net: 1, gross: 1 }],
      skipped: [],
    };
    const skipped = {
      generated: [],
      skipped: [{ employeeId: 2, employeeCode: "30002", name: "B", reason: "No salary" }],
    };
    const both = mergeGenerate(one, skipped);
    expect(both.generated).toHaveLength(1);
    expect(both.skipped).toHaveLength(1);
    expect(generateWording(one, 1, "November 2026", null)).toEqual({
      title: "1 moved to Generated",
      description: "November 2026: check the figures, then Confirm them.",
      variant: "default",
    });
    expect(generateWording(both, 3, "November 2026", "A payroll run is in progress.")).toEqual({
      title: "1 moved to Generated",
      description: "1 could not be worked out (see the list on the page). 1 not done: A payroll run is in progress.",
      variant: "destructive",
    });
    expect(generateWording(skipped, 1, "November 2026", null).variant).toBe("destructive");
  });

  it("tells where a step moved them", () => {
    expect(statusWording("clear", 2, 0, "November 2026", null).title).toBe("2 moved to Confirmed");
    expect(statusWording("unclear", 1, 0, "November 2026", null).title).toBe("1 moved back to Generated");
    expect(statusWording("done", 2, 0, "November 2026", null, 0, "staff")).toEqual({
      title: "2 moved to Finalized",
      description: "Paid separately from the November 2026 payroll",
      variant: "default",
    });
    expect(statusWording("done", 2, 0, "November 2026", null, 0, "production").description).toBeUndefined();
    expect(statusWording("paid", 3, 1, "November 2026", null, 3)).toEqual({
      title: "3 moved to Paid",
      description: "1 not changed (see the list on the page). 3 salary-paid notifications on the way",
      variant: "default",
    });
    expect(statusWording("discard", 1, 0, "November 2026", null, 0, "staff").title).toBe(
      "1 removed from Missed Payroll (back on their Staff Payroll page)",
    );
    expect(statusWording("discard", 1, 0, "November 2026", null, 0, "production").title).toBe(
      "1 moved back to Pending (figures removed)",
    );
    expect(statusWording("clear", 0, 2, "November 2026", null)).toEqual({
      title: "Nothing confirmed",
      description: "2 not changed (see the list on the page)",
      variant: "destructive",
    });
    expect(reportTitle("done", 2)).toBe("2 employees not finalized");
  });

  it("explains an empty tab by its cause and points to the step that fills it", () => {
    expect(stageEmptyInfo("staff", "pending", false, 0, "November 2026")).toEqual({
      title: "Nobody was moved here for November 2026.",
      hint: "Move people from Staff Payroll → Hold / New Joiners / Skipped / Not Included once the month is finalized.",
      action: "staff-payroll",
    });
    expect(stageEmptyInfo("staff", "paid", false, 5, "November 2026")).toEqual({
      title: "Nobody paid yet for November 2026.",
      hint: "Mark finalized salaries as paid in Finalized: they move here.",
      action: null,
    });
    expect(stageEmptyInfo("staff", "confirmed", false, 5, "November 2026").hint).toMatch(/Confirm the figures/);
    expect(stageEmptyInfo("staff", "pending", false, 5, "November 2026").title).toBe(
      "Nobody is waiting to generate for November 2026.",
    );
    expect(stageEmptyInfo("staff", "paid", true, 5, "November 2026").action).toBe("clear");
    expect(stageEmptyInfo("production", "pending", false, 0, "November 2026")).toEqual({
      title: "Nobody was missed in November 2026",
      hint: "The Production Payroll paid everyone it should for November 2026, as far as this list can see.",
      action: "previous",
    });
    expect(stageEmptyInfo("production", "pending", false, 3, "November 2026", "not_cleared").hint).toMatch(
      /marked Cleared/,
    );
    expect(stageNextStep("staff", "finalized")).toMatch(/bank file, then Mark as paid/);
    expect(stageNextStep("staff", "paid")).toMatch(/Paid separately/);
    expect(staffPayrollPagePath(11, 2026)).toBe("/hr/payroll?view=hold&month=11&year=2026");
  });

  it("says what Generate again needs after an attendance change, by status", () => {
    expect(regenerateNote("generated")).toMatch(/press Generate again/);
    expect(regenerateNote("cleared")).toMatch(/Undo confirm first/);
    expect(regenerateNote("done", "staff")).toMatch(/paid separately/);
    expect(regenerateNote("done", "production")).toMatch(/in the month's payroll/);
    expect(regenerateNote("moved")).toMatch(/send any change first/);
    expect(regenerateNote(null)).toMatch(/send any change first/);
  });
});

describe("exports and payment batches", () => {
  it("exports only the rows AT a stage (the ticked ones among them), never the ones that moved on", () => {
    const generated = stageRows(STAFF, "staff", "generated", { filters: NO_FILTERS });
    expect(ids(generated)).toEqual([12, 13, 14, 15]);
    expect(ids(stageExportRows(generated, [], "generated"))).toEqual([12]);
    expect(ids(stageExportRows(generated, [STAFF[1]], "generated"))).toEqual([12]);
    expect(ids(stageExportRows(stageRows(STAFF, "staff", "paid", { filters: NO_FILTERS }), [], "paid"))).toEqual([15]);
    // Pending has no figures; a stage nobody reached has nothing to export
    expect(exportBlock("pending", stageRows(STAFF, "staff", "pending", { filters: NO_FILTERS }))).toBe(
      "Nothing worked out yet: generate first.",
    );
    expect(exportBlock("generated", [STAFF[1]])).toBeNull();
    expect(exportBlock("confirmed", [])).toBe("Nobody is confirmed yet.");
  });

  it("keeps the Paid tab's batch in the address and lists only that batch's rows", () => {
    expect(batchFromUrl({ ...URL_DEFAULTS })).toBeNull();
    expect(batchFromUrl({ batch: "7" })).toBe(7);
    expect(batchFromUrl({ batch: "x" })).toBeNull();
    expect(batchToUrl(7)).toEqual({ stage: "paid", st: "all", page: "1", focus: "", batch: "7" });
    const paid = [
      row(1, { entry: entry("paid", { batchId: 7, batchCode: "MPB-S-2026-08-001" }) }),
      row(2, { entry: entry("paid", { batchId: 8, batchCode: "MPB-S-2026-08-002" }) }),
    ];
    expect(ids(inBatch(paid, 7))).toEqual([1]);
    expect(ids(inBatch(paid, null))).toEqual([1, 2]);
    const label = batchLabel({
      id: 7,
      code: "MPB-S-2026-08-001",
      kind: "staff",
      month: 8,
      year: 2026,
      createdAt: "2026-12-03T10:10:00Z",
      createdBy: "Meena",
      paidOn: "2026-12-03",
      employeeCount: 2,
      totalNet: 15890,
    });
    expect(label.startsWith("MPB-S-2026-08-001 · 3 Dec 2026, ")).toBe(true);
    expect(label.endsWith(" · 2 people · ₹15,890")).toBe(true);
  });
});

describe("files, days and links", () => {
  it("names the files like the server does", () => {
    expect(fallbackFileName({ kind: "report" }, "staff", 11, 2026)).toBe("Missed-Payroll-Staff-November-2026.xlsx");
    expect(fallbackFileName({ kind: "statement", fmt: "pdf" }, "production", 11, 2026)).toBe(
      "Missed-Payroll-Production-November-2026-Salary-Statement.pdf",
    );
    expect(fallbackFileName({ kind: "bank-file" }, "staff", 1, 2027)).toBe(
      "Missed-Payroll-Staff-January-2027-Bank-File.xlsx",
    );
  });

  it("groups the bank check's left-out rows by reason", () => {
    expect(
      leftOutByReason({
        included: [],
        total: 0,
        leftOut: [
          { employeeId: 1, code: "1", name: "A", reason: "No IFSC code" },
          { employeeId: 2, code: "2", name: "B", reason: "Already marked paid" },
          { employeeId: 3, code: "3", name: "C", reason: "No IFSC code" },
        ],
      }),
    ).toEqual([
      { reason: "No IFSC code", count: 2 },
      { reason: "Already marked paid", count: 1 },
    ]);
  });

  it("takes a paid-on day that is real and not after today", () => {
    expect(todayIso(new Date(2026, 10, 3))).toBe("2026-11-03");
    expect(paidOnProblem("2026-11-23", "2026-11-23")).toBeNull();
    expect(paidOnProblem("2026-11-01", "2026-11-23")).toBeNull();
    expect(paidOnProblem("2026-11-24", "2026-11-23")).toMatch(/future/);
    expect(paidOnProblem("", "2026-11-23")).toMatch(/Pick/);
    expect(paidOnProblem("2026-02-30", "2026-11-23")).toMatch(/Pick/);
  });

  it("lays the month out as Monday-first weeks", () => {
    // 1 Nov 2026 is a Sunday: six empty cells before it
    const days = Array.from({ length: 30 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, "0")}` }));
    const weeks = monthWeeks(days);
    expect(weeks).toHaveLength(6);
    expect(weeks[0].slice(0, 6)).toEqual([null, null, null, null, null, null]);
    expect(weeks[0][6]?.date).toBe("2026-11-01");
    expect(weeks[5][0]?.date).toBe("2026-11-30");
    expect(weeks.every((w) => w.length === 7)).toBe(true);
    expect(monthWeeks([])).toEqual([]);
  });

  it("sends Not cleared rows to their payroll, and no-salary rows to the profile", () => {
    expect(payrollLink({ payroll: { id: 41 } as MissedRow["payroll"], payCycle: null }, "staff")).toBe(
      "/hr/payroll/details/41",
    );
    expect(payrollLink({ payroll: { id: 41 } as MissedRow["payroll"], payCycle: "weekly" }, "production")).toBe(
      "/hr/production-payroll/details/41",
    );
    expect(payrollLink({ payroll: null, payCycle: "biweekly" }, "production")).toBe("/hr/production-payroll/biweekly");
    expect(payrollLink({ payroll: null, payCycle: null }, "production")).toBeNull();
    expect(payrollLink({ payroll: null, payCycle: null }, "staff")).toBeNull();
    expect(profileEditPath(12)).toBe("/hr/employees/12/edit");
  });

  it("shows the server's own sentence for an error", () => {
    expect(errorText(new MissedPayrollDownloadError("Nobody to pay"))).toBe("Nobody to pay");
    const api = new ApiError(
      new Response(null, { status: 409 }),
      { error: "A payroll run is in progress." },
      { method: "POST", url: "/api/missed-payroll/done" },
    );
    expect(errorText(api)).toBe("A payroll run is in progress.");
    expect(errorText(null)).toMatch(/Could not reach the server/);
  });
});
