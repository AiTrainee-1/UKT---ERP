import { describe, expect, it } from "vitest";
import { itemChanges } from "./request/SettlementTab";
import { detail, notice, row, SETTINGS, settlement } from "./fixtures";
import {
  allowed,
  clearanceDepartments,
  handoverStatusOf,
  noticeOf,
  noticePreview,
  offlineProblems,
  rowClearance,
  separationReady,
  settlementProblems,
  tilesOf,
  totalsOf,
  wagesOverdue,
  checkLabel,
} from "./logic";
import { legacyTarget, requestAddress, tabOf } from "./routes";
import { checks } from "./fixtures";

// Staff Offboarding's pure rules: the addresses, the Overview figures, the notice and clearance figures, what may be done
// (the server's allowedActions first), the settlement editor's sums and the body it sends, the policy's notice before
// registering, and the separation checks.

describe("the addresses", () => {
  it("reads a tab and a resignation's page from the path, and sends the old page to the Requests tab", () => {
    expect(tabOf("/hr/resignation/notice-period")).toBe("notice-period");
    expect(tabOf("/hr/resignation")).toBeNull();
    expect(tabOf("/hr/resignation/nope")).toBeNull();
    expect(requestAddress("/hr/resignation/requests/12/settlement")).toEqual({ id: 12, tab: "settlement" });
    expect(requestAddress("/hr/resignation/requests/12")).toEqual({ id: 12, tab: null });
    expect(requestAddress("/hr/resignation/requests")).toBeNull();
    expect(legacyTarget("")).toBe("/hr/resignation/requests");
    expect(legacyTarget("?q=arun")).toBe("/hr/resignation/requests?q=arun");
    expect(legacyTarget("?id=12")).toBe("/hr/resignation/requests/12/timeline");
  });
});

describe("the Overview figures", () => {
  it("takes the server's tiles, else adds up the stages", () => {
    expect(
      tilesOf({ counts: {}, tiles: { total: 18, approvalPending: 3, exited: 4 }, pendingActions: [] }),
    ).toMatchObject({
      total: 18,
      approvalPending: 3,
      exited: 4,
      noticePeriod: 0,
    });
    const counted = tilesOf({
      counts: { submitted: 1, under_review: 2, withdrawal_requested: 1, notice_period: 5, separated: 2, completed: 2 },
      pendingActions: [],
    });
    expect(counted).toMatchObject({ approvalPending: 4, noticePeriod: 5, exited: 4, total: 13 });
  });
});

describe("a row's figures", () => {
  it("uses the server's notice block, and works it out when a figure is missing", () => {
    expect(noticeOf(row(), "2026-12-16")).toEqual({ days: 30, served: 18, left: 12, percent: 60, lwd: "2026-12-28" });
    const bare = row({
      notice: {
        ...notice(),
        totalDays: null,
        daysServed: undefined as never,
        daysLeft: null,
        percent: undefined as never,
      },
    });
    expect(noticeOf(bare, "2026-12-18")).toMatchObject({ days: 30, left: 10, served: 20, percent: 67 });
  });

  it("counts not applicable as cleared and lists the departments seen", () => {
    expect(rowClearance(row())).toEqual({ done: 1, total: 2, issues: 0 });
    expect(rowClearance(row({ clearance: { ...row().clearance, total: 0, items: [] } }))).toBeNull();
    expect(clearanceDepartments([row(), row({ id: 13 })])).toEqual([
      { key: "it", label: "IT / EDP" },
      { key: "accounts", label: "Accounts" },
    ]);
    expect(handoverStatusOf(row())).toBe("not_started");
    expect(handoverStatusOf(row({ handover: { submitted: true, submittedAt: "x", hodAcknowledged: true } }))).toBe(
      "acknowledged",
    );
  });

  it("marks wages overdue from the server's flag, else from the date", () => {
    expect(wagesOverdue({ wagesDueDate: "2026-12-30", status: "draft", wagesOverdue: true }, "2026-12-01")).toBe(true);
    expect(wagesOverdue({ wagesDueDate: "2026-12-30", status: "draft" }, "2026-12-31")).toBe(true);
    expect(wagesOverdue({ wagesDueDate: "2026-12-30", status: "paid" }, "2027-01-05")).toBe(false);
  });
});

describe("what may be done", () => {
  it("follows the server's allowedActions, and the stage when an older server sends none", () => {
    expect(allowed(detail(), "changeLwd")).toBe(true);
    expect(allowed(detail(), "approve")).toBe(false);
    const old = detail({ allowedActions: {} });
    expect(allowed(old, "earlyRelease")).toBe(true);
    expect(allowed(old, "confirmSeparation")).toBe(false);
    const ready = detail({ allowedActions: {}, request: { ...detail().request, stage: "ready_for_separation" } });
    expect(allowed(ready, "confirmSeparation")).toBe(true);
  });

  it("is ready to separate only when every check passes, and says Department Head", () => {
    expect(separationReady(checks())).toBe(true);
    expect(separationReady(checks(["clearance_recorded"]))).toBe(false);
    expect(separationReady([])).toBe(false);
    expect(checkLabel({ label: "HOD responsibilities handed over" })).toBe(
      "Department Head responsibilities handed over",
    );
  });
});

describe("the settlement editor", () => {
  it("adds up the confirmed earnings and deductions (a suggestion counts once confirmed), and wants a reason", () => {
    expect(totalsOf(settlement().items!)).toEqual({ earnings: 30000, deductions: 0, net: 30000 });
    expect(totalsOf(settlement().items!.map((i) => ({ ...i, confirmed: true })))).toEqual({
      earnings: 30000,
      deductions: 8800,
      net: 21200,
    });
    expect(settlementProblems([{ label: "", amount: -1 }], { changed: true, note: "" })).toEqual({
      "label.0": "Name the item.",
      "amount.0": "An amount of 0 or more.",
      note: "Say why the settlement changed (it is kept in its history).",
    });
  });

  it("sends every item with its id, a removed one flagged, a new one with its basis", () => {
    const [salary, advance] = settlement().items!;
    const body = itemChanges([
      { ...salary, amount: 31000 },
      { ...advance, removed: true },
      {
        ...salary,
        id: undefined,
        code: "incentives",
        label: "Festival incentive",
        amount: 500,
        basis: "HR",
        source: "manual",
      },
      { ...salary, id: undefined, label: "dropped", removed: true },
    ]);
    expect(body).toEqual([
      { id: 1, kind: "earning", code: "earned_salary", label: "Pending earned salary", amount: 31000, confirmed: true },
      {
        id: 2,
        kind: "deduction",
        code: "advance_recovery",
        label: "Outstanding salary advance",
        amount: 8800,
        remove: true,
      },
      { kind: "earning", code: "incentives", label: "Festival incentive", amount: 500, confirmed: true, basis: "HR" },
    ]);
  });
});

describe("registering an offline resignation", () => {
  it("shows the policy's notice before saving: the designation's own, else the default", () => {
    expect(noticePreview(SETTINGS, 9, "2026-11-28")).toEqual({
      days: 45,
      basis: "calendar",
      computed: "2027-01-12",
      source: "designation: Application Developer",
    });
    expect(noticePreview(SETTINGS, 3, "2026-11-28")).toMatchObject({
      days: 30,
      computed: "2026-12-28",
      source: "company default",
    });
    expect(noticePreview({ ...SETTINGS, noticeBasis: "working" }, 3, "2026-11-28")?.computed).toBeNull();
    expect(noticePreview(undefined, 3, "2026-11-28")).toBeNull();
  });

  it("checks the form", () => {
    const file = new File(["x"], "letter.pdf", { type: "application/pdf" });
    expect(
      offlineProblems(
        {
          employeeId: "",
          reason: "",
          remarks: "",
          submittedOn: "2026-12-05",
          requestedLwd: "2026-12-01",
          evidence: null,
        },
        "2026-12-01",
      ),
    ).toEqual({
      employeeId: "Choose the employee who resigned.",
      reason: "Write the reason for the resignation.",
      submittedOn: "The day cannot be in the future.",
      requestedLwd: "The last working date is before the resignation date.",
      evidence: "Attach the written resignation (a scan or photo).",
    });
    expect(
      offlineProblems(
        {
          employeeId: "85",
          reason: "Career growth",
          remarks: "",
          submittedOn: "2026-11-28",
          requestedLwd: "",
          evidence: file,
        },
        "2026-12-01",
      ),
    ).toEqual({});
  });
});
