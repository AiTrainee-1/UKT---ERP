import { describe, expect, it } from "vitest";
import type { OtBalance, OvertimeRow, PlacementDay } from "@/lib/api-client/custom-hooks";
import { ot } from "../fixtures";
import {
  ASSIGN_RIGHT_NEEDED,
  allowanceDayDescribe,
  allowanceDayMark,
  allowanceDayNote,
  allowanceDayOk,
  allowanceDayProblem,
  appliedText,
  assignedTitle,
  itemPause,
  assignSummaryText,
  availableItems,
  balanceLine,
  balanceRest,
  canAssignRow,
  canPlaceShiftRow,
  itemOfRow,
  itemTitle,
  minutesOf,
  otAssignPause,
  rowAssignBlock,
  targetOfRow,
  type1V2State,
  valueOf,
  wholeDayOk,
  wholeDayProblem,
} from "./ot-assign-logic";
import { claimChip, filterType1, isType1Filter, isV2Row, otKpis, type1V2Key } from "./ot-logic";

// OT compensation on a chosen date (2026-11-30): the rules HR's assign dialog and the Type 1 list read the server's answers
// with.

const day = (over: Partial<PlacementDay> = {}): PlacementDay => ({
  date: "2026-10-20",
  weekday: "Tue",
  status: "future",
  label: "Still to come",
  selectable: true,
  room: 1,
  amounts: [],
  suggested: null,
  reason: null,
  earns: null,
  firstPunch: null,
  lastPunch: null,
  manual: false,
  placed: [],
  ...over,
});

const late = (minutes: number, over: Partial<PlacementDay> = {}) =>
  day({
    date: "2026-10-08",
    status: "late",
    label: "Late",
    isLate: true,
    lateMinutes: minutes,
    firstPunch: "09:12",
    selectable: true,
    ...over,
  });

const CONFIG = { masterEnabled: true, allowanceEnabled: true, shiftEnabled: true };

describe("what is assigned", () => {
  it("reads a Type 1 row as its minutes and a Type 2 row as its credit", () => {
    const t1 = ot(1, { allowanceMinutes: 60, otMinutes: 130 });
    expect(itemOfRow(t1)).toEqual({
      type: "allowance",
      recordId: 1,
      workDate: "2026-10-05",
      minutes: 60,
      shifts: null,
      extraMinutes: 130,
    });
    const t2 = ot(2, { otType: "shift", creditShifts: 0.75, creditRule: "quarters", suggestedShifts: 0.5 });
    expect(itemOfRow(t2)).toMatchObject({ type: "shift", recordId: 2, shifts: 0.75, minutes: null });
    // before the quarters rule: the ladder's suggestion
    expect(itemOfRow(ot(3, { otType: "shift", creditRule: "ladder", suggestedShifts: 0.5 })).shifts).toBe(0.5);
    expect(targetOfRow(t1)).toMatchObject({ employeeId: 11, employeeName: "Employee 1", employeeCode: "E11" });
  });

  it("takes the calendar's minutes and value first, the item's otherwise", () => {
    const item = itemOfRow(ot(1, { allowanceMinutes: 30 }));
    expect(minutesOf({ minutes: 60 }, item)).toBe(60);
    expect(minutesOf({ minutes: null }, item)).toBe(30);
    expect(minutesOf(undefined, item)).toBe(30);
    const shift = { type: "shift" as const, recordId: 2, workDate: "2026-10-09", minutes: null, shifts: 0.5 };
    expect(valueOf({ shifts: 0.75, total: 0.5 }, shift)).toBe(0.75);
    expect(valueOf({ total: 1 }, shift)).toBe(1);
    expect(valueOf({ total: 0 }, shift)).toBe(0.5);
    expect(valueOf(undefined, shift)).toBe(0.5);
  });

  it("names the item", () => {
    expect(itemTitle({ type: "allowance", workDate: "2026-11-12", minutes: 30, shifts: null })).toBe(
      "OT allowance of Thu 12 Nov · 30 min",
    );
    expect(itemTitle({ type: "shift", workDate: "2026-11-12", minutes: null, shifts: 0.75 })).toBe(
      "OT shift of Thu 12 Nov · 0.75 shift",
    );
  });
});

describe("Type 1 days", () => {
  it("takes a late day within the minutes and a day to come; never a day late beyond them", () => {
    expect(allowanceDayOk(late(12), 30)).toBe(true);
    expect(allowanceDayOk(late(30), 30)).toBe(true);
    expect(allowanceDayOk(late(45), 30)).toBe(false);
    // the server said selectable, but the day is late beyond the allowance: still refused
    expect(allowanceDayOk(late(45, { selectable: true }), 30)).toBe(false);
    expect(allowanceDayOk(day(), 30)).toBe(true);
    expect(allowanceDayOk(day({ selectable: false, status: "present", reason: "On time." }), 30)).toBe(false);
  });

  it("says why a day cannot take it: the server's sentence first", () => {
    expect(allowanceDayProblem(late(12), 30)).toBeNull();
    expect(allowanceDayProblem(late(45, { reason: null }), 30)).toBe(
      "Late by 45 min: more than the 30 min allowance covers, so the day stays Late.",
    );
    expect(allowanceDayProblem(late(45, { reason: "Too late for it." }), 30)).toBe("Too late for it.");
    expect(allowanceDayProblem(day({ selectable: false, label: "Absent", reason: null }), 30)).toBe(
      "Absent: the allowance has nothing to cover on it.",
    );
  });

  it("marks a late day with its minutes, and says what placing it does", () => {
    expect(allowanceDayMark(late(12))).toBe("+12m");
    expect(allowanceDayMark(day({ status: "today" }))).toBe("Today");
    expect(allowanceDayDescribe(late(1))).toBe("late by 1 minute");
    expect(allowanceDayDescribe(day())).toBeNull();
    expect(allowanceDayNote(late(12), 30)).toBe(
      "Late by 12 min (first punch 09:12): the 30 min allowance covers it, so the day is worked out again without the Late mark.",
    );
    // too late: the reason says it, and the punches are on the line above
    expect(allowanceDayNote(late(45), 30)).toBeNull();
    expect(allowanceDayNote(day(), 60)).toBe(
      "On this day the on-time limit moves by 1 h: arriving within it is not Late.",
    );
    expect(allowanceDayNote(day({ selectable: false }), 30)).toBeNull();
  });
});

describe("Type 2 days", () => {
  it("takes only a day that holds the whole value", () => {
    expect(wholeDayOk(day({ amounts: [0.25, 0.5, 0.75, 1] }), 0.75)).toBe(true);
    expect(wholeDayOk(day({ amounts: [0.75] }), 0.75)).toBe(true);
    expect(wholeDayOk(day({ amounts: [0.25, 0.5] }), 0.75)).toBe(false);
    // an older reply with no amounts: the day's own word and room
    expect(wholeDayOk(day({ amounts: [], selectable: true, room: 1 }), 0.75)).toBe(true);
    expect(wholeDayOk(day({ amounts: [], selectable: true, room: 0.5 }), 0.75)).toBe(false);
    expect(wholeDayOk(day({ amounts: [1] }), 0)).toBe(false);
  });

  it("says why a day cannot hold it", () => {
    expect(wholeDayProblem(day({ amounts: [0.25, 0.5] }), 0.75)).toBe(
      "This day can take at most 0.50 shift: the 0.75 shift is placed whole on one day.",
    );
    expect(wholeDayProblem(day({ amounts: [], selectable: false, reason: "A Sunday." }), 0.75)).toBe("A Sunday.");
    expect(wholeDayProblem(day({ amounts: [0.75] }), 0.75)).toBeNull();
  });
});

describe("the words of the dialog", () => {
  it("says what Assign does for each type", () => {
    expect(assignSummaryText("Asha K", { type: "allowance" }, { minutes: 30, value: 0 }, "2026-10-20", day())).toBe(
      "Asha K's on-time limit on Tue 20 Oct moves by 30 min: arriving within it is not Late. It applies at once.",
    );
    expect(assignSummaryText("Asha K", { type: "allowance" }, { minutes: 30, value: 0 }, "2026-10-08", late(12))).toBe(
      "Asha K's on-time limit on Thu 8 Oct moves by 30 min: arriving within it is not Late. Thu 8 Oct was late by 12 min: it is worked out again without the Late mark. It applies at once.",
    );
    expect(assignSummaryText("Asha K", { type: "shift" }, { minutes: 0, value: 0.5 }, "2026-10-20")).toBe(
      "Asha K gets 0.50 shift off on Tue 20 Oct. It is sent to the Department Head, then HR: nothing is given until HR approves it.",
    );
    // a Type 2 value is sent for approval (owner 2026-12-02); an allowance is applied
    expect(assignedTitle({ type: "shift" })).toBe("Sent for approval");
    expect(assignedTitle({ type: "allowance" })).toBe("Applied");
    expect(appliedText("Asha K", { type: "shift" }, "2026-10-20")).toBe(
      "Asha K: Tue 20 Oct is sent to the Department Head, then HR. Nothing is given until HR approves it.",
    );
    // a worked Sunday is named as such
    expect(
      itemTitle({
        type: "shift",
        workDate: "2026-11-22",
        minutes: null,
        shifts: 1,
        offDay: true,
        workLabel: "Sunday work",
      }),
    ).toBe("Sunday work of Sun 22 Nov · 1.00 shift");
    expect(itemPause({ reason: "Paused: Type 2 is off", setting: "shift-enabled" }, { offDay: true })).toBeNull();
    expect(itemPause({ reason: "Paused: Type 2 is off", setting: "shift-enabled" }, { offDay: false })).not.toBeNull();
    expect(appliedText("Asha K", { type: "allowance" }, "2026-10-20")).toContain("placed on Tue 20 Oct");
  });
});

describe("who may assign, and when", () => {
  it("pauses on the master switch, the type's own switch, then the approval right", () => {
    expect(otAssignPause(CONFIG, false, "allowance", true)).toBeNull();
    expect(otAssignPause(CONFIG, true, "allowance", true)?.reason).toMatch(/OT \/ Compensation features/);
    expect(otAssignPause({ ...CONFIG, masterEnabled: false }, false, "shift", true)?.reason).toMatch(/switched off/);
    expect(otAssignPause({ ...CONFIG, allowanceEnabled: false }, false, "allowance", true)).toEqual({
      reason: "Paused: Type 1 (OT late-in allowance) is switched off in Settings → Compensation",
      setting: "allowance-enabled",
    });
    // Type 1 off leaves Type 2 alone
    expect(otAssignPause({ ...CONFIG, allowanceEnabled: false }, false, "shift", true)).toBeNull();
    expect(otAssignPause({ ...CONFIG, shiftEnabled: false }, false, "shift", true)?.setting).toBe("shift-enabled");
    expect(otAssignPause(CONFIG, false, "shift", false)).toEqual({ reason: ASSIGN_RIGHT_NEEDED });
    // no config yet: only the right
    expect(otAssignPause(undefined, false, "allowance", true)).toBeNull();
  });
});

describe("Type 1 rows as balance items", () => {
  const row = (over: Partial<OvertimeRow>) => ot(1, over);

  it("knows a row from a server with standings, and maps its words", () => {
    expect(isV2Row(row({}))).toBe(false);
    expect(isV2Row(row({ claimStatus: "" }))).toBe(false);
    expect(isV2Row(row({ claimStatus: "available" }))).toBe(true);
    expect(type1V2Key(row({ claimStatus: "rejected" }))).toBe("available");
    expect(type1V2Key(row({ claimStatus: "pending_hod" }))).toBe("hod");
    expect(type1V2Key(row({ claimStatus: "placed" }))).toBe("used");
    expect(type1V2Key(row({ claimStatus: "auto" }))).toBe("auto");
    expect(type1V2Key(row({ claimStatus: "something_new" }))).toBeNull();
  });

  it("puts each standing into the list's words", () => {
    expect(type1V2State(row({ claimStatus: "available" }), "2026-11-01")).toMatchObject({
      status: "available",
      text: "Available",
      tone: "accent",
      sub: null,
    });
    expect(
      type1V2State(
        row({
          claimStatus: "available",
          claim: {
            id: 9,
            kind: "ot_allowance",
            status: "rejected",
            shifts: null,
            minutes: 30,
            raisedByRole: "employee",
          },
        }),
        null,
      ).sub,
    ).toBe("Last claim rejected");
    expect(type1V2State(row({ claimStatus: "pending", useDate: "2026-12-03" }), null)).toMatchObject({
      status: "hod",
      text: "Waiting for HOD",
      sub: "For Thu 3 Dec",
    });
    expect(type1V2State(row({ claimStatus: "used", useDate: "2026-12-03" }), null).text).toBe("Used on 3 Dec");
    expect(type1V2State(row({ claimStatus: "used", useDate: null, appliesOn: null, usedOn: null }), null).text).toBe(
      "Used",
    );
    const auto = type1V2State(
      row({ claimStatus: "auto", allowanceStatus: "used", usedOn: "2026-10-07", usedMinutes: 18 }),
      "2026-11-01",
    );
    expect(auto).toMatchObject({
      status: "auto",
      text: "Automatic (before 1 Nov)",
      sub: "Used on 7 Oct 2026 (18 min)",
    });
    expect(type1V2State(row({ claimStatus: "auto" }), null).text).toBe("Automatic (old rule)");
    // a word the page does not know keeps the server's own
    expect(type1V2State(row({ claimStatus: "frozen", claimStatusLabel: "Frozen by HR" }), null)).toMatchObject({
      status: "other",
      text: "Frozen by HR",
    });
  });

  it("lets HR assign an available allowance only", () => {
    expect(canAssignRow(row({ claimStatus: "available" }))).toBe(true);
    expect(canAssignRow(row({ canAssign: true }))).toBe(true);
    expect(canAssignRow(row({ claimStatus: "pending" }))).toBe(false);
    expect(canAssignRow(row({ claimStatus: "used" }))).toBe(false);
    expect(canAssignRow(row({}))).toBe(false);
    expect(canAssignRow(ot(2, { otType: "shift", canAssign: true }))).toBe(false);
    // the server's own word (canAssignDate) also offers it; a "no" greys it out with a sentence
    expect(canAssignRow(row({ canAssignDate: true }))).toBe(true);
    expect(canAssignRow(row({ claimStatus: "available", canAssignDate: false }))).toBe(true);
    expect(rowAssignBlock(row({ canAssignDate: false }))).toMatch(/cannot be assigned now/);
    expect(rowAssignBlock(row({ canAssignDate: true }))).toBeNull();
    expect(rowAssignBlock(row({}))).toBeNull();
  });

  it("offers Choose date on an available Type 2 value, or a claimable one from an older server", () => {
    const shift = (over: Partial<OvertimeRow>) => ot(2, { otType: "shift", ...over });
    expect(canPlaceShiftRow(shift({ claimStatus: "available" }), false)).toBe(true);
    expect(canPlaceShiftRow(shift({ canAssignDate: true }), false)).toBe(true);
    expect(canPlaceShiftRow(shift({ claimStatus: "pending_hr" }), true)).toBe(false);
    expect(canPlaceShiftRow(shift({ claimStatus: "paid" }), false)).toBe(false);
    // an older server: no standing, the claim workflow's claimable decides
    expect(canPlaceShiftRow(shift({}), true)).toBe(true);
    expect(canPlaceShiftRow(shift({}), false)).toBe(false);
    expect(canPlaceShiftRow(ot(1, { claimStatus: "available" }), true)).toBe(false);
  });

  it("filters by standing, and leaves an older row to the claim workflow's statuses", () => {
    const rows = [
      ot(1, { claimStatus: "available" }),
      ot(2, { claimStatus: "pending" }),
      ot(3, { claimStatus: "used" }),
      ot(4, { claimStatus: "auto" }),
    ];
    expect(isType1Filter("hod")).toBe(true);
    expect(isType1Filter("claimable")).toBe(true);
    expect(isType1Filter("nonsense")).toBe(false);
    expect(filterType1(rows, "available", null).map((r) => r.id)).toEqual([1]);
    expect(filterType1(rows, "hod", null).map((r) => r.id)).toEqual([2]);
    expect(filterType1(rows, "used", null).map((r) => r.id)).toEqual([3]);
    expect(filterType1(rows, "auto", null).map((r) => r.id)).toEqual([4]);
    expect(filterType1(rows, "all", null)).toHaveLength(4);
  });

  it("counts the tiles from the standings", () => {
    const k = otKpis([
      ot(1, { claimStatus: "available", allowanceMinutes: 30 }),
      ot(2, { claimStatus: "pending", allowanceMinutes: 30 }),
      ot(3, { claimStatus: "used", allowanceMinutes: 60, usedMinutes: null }),
      ot(4, { claimStatus: "auto", allowanceStatus: "used", usedMinutes: 10 }),
      ot(5, { claimStatus: "auto", allowanceStatus: "not_used" }),
    ]);
    expect(k.allowanceV2).toBe(true);
    expect(k.allowanceEarned).toBe(5);
    expect(k.allowanceClaimable).toBe(1);
    expect(k.allowanceClaimPending).toBe(1);
    expect(k.allowanceUsed).toBe(2);
    expect(k.allowanceUsedMinutes).toBe(70);
    expect(k.allowanceNotUsed).toBe(1);
    expect(otKpis([ot(1, {})]).allowanceV2).toBeUndefined();
  });

  it("names a Type 2 claim the Department Head approved as waiting for HR", () => {
    const base = {
      id: 1,
      kind: "ot_shift",
      status: "pending" as const,
      shifts: 0.5,
      minutes: null,
      raisedByRole: "employee",
    };
    expect(claimChip({ ...base, stage: "hr", hodName: "Suresh" })).toEqual({
      text: "Waiting for HR",
      tone: "warning",
      title: "Raised by the employee; approved by Suresh, waiting for HR to decide.",
    });
    // a Type 2 claim names whose turn it is (the Department Head, then HR); a Type 1 claim keeps "Claim pending"
    expect(claimChip({ ...base, stage: "hod" }).text).toBe("Waiting for the Department Head");
    expect(claimChip({ ...base, kind: "ot_allowance", stage: "hod" }).text).toBe("Claim pending");
  });
});

describe("the balance of Assign compensation", () => {
  const item = (recordId: number, type: "allowance" | "shift", status: string, workDate: string) => ({
    recordId,
    type,
    workDate,
    extraMinutes: 90,
    lastPunch: "19:00",
    minutes: type === "allowance" ? 30 : null,
    shifts: type === "shift" ? 0.5 : null,
    status,
    statusLabel: null,
    useDate: null,
    expiresOn: null,
    usableFrom: null,
    expiryLabel: null,
    claimBy: null,
    usableUntil: null,
    canClaim: status === "available",
    canUseToday: false,
    claim: null,
    offDay: false,
    workKind: null,
    workLabel: null,
    holidayName: null,
    compType: null,
    suggestedShifts: null,
  });
  const balance: Pick<OtBalance, "allowance" | "shift"> = {
    allowance: {
      enabled: true,
      available: 2,
      availableMinutes: 60,
      pending: 1,
      used: 3,
      expired: 0,
      items: [
        item(1, "allowance", "available", "2026-11-03"),
        item(2, "allowance", "pending", "2026-11-04"),
        item(3, "allowance", "available", "2026-11-10"),
      ],
    },
    shift: {
      enabled: true,
      available: 0,
      availableShifts: 0,
      pending: 0,
      placed: 0,
      expired: 0,
      items: [item(4, "shift", "placed", "2026-11-05")],
    },
  };

  it("lists what can be assigned, newest OT day first", () => {
    expect(availableItems(balance, "allowance").map((i) => i.recordId)).toEqual([3, 1]);
    expect(availableItems(balance, "shift")).toEqual([]);
  });

  it("puts the figures in a line", () => {
    expect(balanceLine(balance, "allowance")).toBe("2 available · 1 h");
    expect(balanceLine(balance, "shift")).toBe("None available");
    expect(balanceLine({ ...balance, shift: { ...balance.shift, available: 2, availableShifts: 1.25 } }, "shift")).toBe(
      "2 available · 1.25 shifts",
    );
    expect(balanceRest(balance, "allowance")).toBe("1 waiting for the Department Head · 3 used");
    expect(balanceRest(balance, "shift")).toBeNull();
  });
});
