import { describe, expect, it } from "vitest";
import type { PayrollSettingsItem } from "@/lib/api-client/custom-hooks";
import {
  carriedKeysFrom,
  firstError,
  nextMorningErrors,
  sameStaff,
  staffAccess,
  staffChanges,
  staffDraftFrom,
  staffPayload,
  validateStaff,
} from "./form";

const SERVER: Partial<PayrollSettingsItem> = {
  attendanceMode: "strict",
  simpleHalfShiftCutoff: "13:30",
  morningLateInEnabled: true,
  eveningEarlyOutEnabled: false,
  halfDayFirstHalfEndTime: "13:30",
  halfDaySecondHalfStartTime: "14:30",
  arrivalLateWindowMinutes: 60,
  arrivalPermissionWindowMinutes: 60,
  arrivalExtraMinutes: 20,
  arrivalQuarterDeduction: 0.25,
  afternoonLateWindowMinutes: 60,
  afternoonPermissionWindowMinutes: 60,
  lastPunchPostShiftGraceHours: 9,
  firstPunchPreShiftBufferHours: 2,
  prodFirstHalfStart: "08:30",
  prodFirstHalfEnd: "12:30",
  prodSecondHalfStart: "13:30",
  prodSecondHalfEnd: "17:30",
  prodExtraStart: "17:50",
  prodExtraEnd: "20:00",
  defaultShiftGraceMinutes: 15,
  defaultShiftFirstHalfEnd: "13:30",
  defaultShiftLunchDurationMinutes: 60,
  defaultShiftLunchGraceMinutes: 10,
  companyWideRulesEditable: true,
};

const saved = staffDraftFrom(SERVER);
const carried = carriedKeysFrom(SERVER);
const access = staffAccess(SERVER);

describe("loading", () => {
  it("reads every Staff setting as the text its box shows", () => {
    expect(saved).toEqual({
      attendanceMode: "strict",
      morningLateInEnabled: true,
      eveningEarlyOutEnabled: false,
      // this server does not report Penalty Early Out (an older backend): defaults, and it cannot be changed
      earlyOutPenaltyEnabled: null,
      earlyOutPenaltyMinutes: "75",
      earlyOutPenaltyDeduction: "0.25",
      earlyOutPenaltyFrom: "shift_end",
      earlyOutPenaltyInLatePool: false,
      // nor the Half Day for leaving early time: it cannot be changed either
      earlyOutHalfDayBefore: null,
      secondHalfStart: "14:30",
      lateWindow: "60",
      permissionWindow: "60",
      extraMinutes: "20",
      quarterDeduction: "0.25",
      nightLateWindow: "60",
      lunchPermissionZone: "60",
      forgottenExitHours: "9",
      earlyArrivalProtectionHours: "2",
      // nor the next-morning cut-off: the default time, no date, and it cannot be changed
      nextMorningEnabled: null,
      nextMorningCutoff: "06:00",
      nextMorningFrom: "",
    });
  });

  it("says what an older backend or a branch login cannot change", () => {
    expect(access).toEqual({
      companyWideEditable: true,
      halfDayReported: true,
      arrivalReported: true,
      morningReported: true,
      eveningReported: true,
      penaltyReported: false,
      nextMorningReported: false,
    });
    const old = staffAccess({ attendanceMode: "simple" });
    expect(old).toMatchObject({ halfDayReported: false, arrivalReported: false, morningReported: false });
    expect(staffDraftFrom({}).morningLateInEnabled).toBeNull();
    expect(staffAccess({ ...SERVER, companyWideRulesEditable: false }).companyWideEditable).toBe(false);
  });
});

describe("the Save Attendance Settings request", () => {
  it("sends the same keys as always, the dead ones exactly as loaded, and a switch only when it changed", () => {
    const body = staffPayload({ ...saved, lateWindow: "45" }, saved, carried, access);
    expect(Object.keys(body).sort()).toEqual(
      [
        "attendanceMode",
        "simpleHalfShiftCutoff",
        "halfDaySecondHalfStartTime",
        "arrivalLateWindowMinutes",
        "arrivalPermissionWindowMinutes",
        "arrivalExtraMinutes",
        "arrivalQuarterDeduction",
        "afternoonLateWindowMinutes",
        "afternoonPermissionWindowMinutes",
        "lastPunchPostShiftGraceHours",
        "firstPunchPreShiftBufferHours",
        "prodFirstHalfStart",
        "prodFirstHalfEnd",
        "prodSecondHalfStart",
        "prodSecondHalfEnd",
        "prodExtraStart",
        "prodExtraEnd",
        "defaultShiftGraceMinutes",
        "defaultShiftFirstHalfEnd",
        "defaultShiftLunchDurationMinutes",
        "defaultShiftLunchGraceMinutes",
      ].sort(),
    );
    expect(body).toMatchObject({
      arrivalLateWindowMinutes: 45,
      arrivalQuarterDeduction: 0.25,
      lastPunchPostShiftGraceHours: 9,
      defaultShiftGraceMinutes: 15,
      prodExtraEnd: "20:00",
    });
    expect("halfDayFirstHalfEndTime" in body).toBe(false);

    const flipped = staffPayload({ ...saved, eveningEarlyOutEnabled: true }, saved, carried, access);
    expect(flipped.eveningEarlyOutEnabled).toBe(true);
    expect("morningLateInEnabled" in flipped).toBe(false);
  });

  it("leaves the company-wide rules out for a branch login and for what the server did not report", () => {
    const branch = staffPayload(
      { ...saved, eveningEarlyOutEnabled: true },
      saved,
      carried,
      staffAccess({ ...SERVER, companyWideRulesEditable: false }),
    );
    for (const key of [
      "morningLateInEnabled",
      "eveningEarlyOutEnabled",
      "halfDaySecondHalfStartTime",
      "arrivalLateWindowMinutes",
      "arrivalQuarterDeduction",
    ]) {
      expect(key in branch).toBe(false);
    }
    expect(branch.afternoonLateWindowMinutes).toBe(60);

    const old = staffAccess({ ...SERVER, halfDaySecondHalfStartTime: undefined, arrivalLateWindowMinutes: undefined });
    const body = staffPayload(saved, saved, carried, old);
    expect("halfDaySecondHalfStartTime" in body).toBe(false);
    expect("arrivalLateWindowMinutes" in body).toBe(false);
  });

  it("falls back to the tab's old defaults for the carried keys", () => {
    expect(carriedKeysFrom({})).toEqual({
      simpleHalfShiftCutoff: "13:30",
      prodFirstHalfStart: "08:30",
      prodFirstHalfEnd: "12:30",
      prodSecondHalfStart: "13:30",
      prodSecondHalfEnd: "17:30",
      prodExtraStart: "17:50",
      prodExtraEnd: "20:00",
      defaultShiftGraceMinutes: 15,
      defaultShiftFirstHalfEnd: "13:30",
      defaultShiftLunchDurationMinutes: 60,
      defaultShiftLunchGraceMinutes: 10,
    });
  });
});

describe("checks before saving", () => {
  it("accepts the saved values", () => {
    expect(validateStaff(saved, access)).toEqual({});
    expect(firstError(validateStaff(saved, access))).toBeNull();
  });

  it("names the arrival number that is wrong, with the server's own message", () => {
    const errors = validateStaff({ ...saved, lateWindow: "300" }, access);
    expect(errors.arrival).toBe("Late window must be a whole number of minutes between 0 and 240.");
    expect(errors.lateWindow).toBeTruthy();
    expect(errors.permissionWindow).toBeUndefined();
    expect(validateStaff({ ...saved, quarterDeduction: "1.5" }, access).quarterDeduction).toBe(
      "Quarter-shift deduction must be between 0 and 1 shift, with at most 2 decimals.",
    );
    expect(validateStaff({ ...saved, extraMinutes: "" }, access).extraMinutes).toBeTruthy();
  });

  it("checks Second Half Start, the lunch numbers and the hours (one decimal, 0-24)", () => {
    expect(validateStaff({ ...saved, secondHalfStart: "" }, access).secondHalfStart).toBe(
      "Enter Second Half Start as a valid clock time.",
    );
    expect(validateStaff({ ...saved, nightLateWindow: "12.5" }, access).nightLateWindow).toBeTruthy();
    expect(validateStaff({ ...saved, lunchPermissionZone: "-5" }, access).lunchPermissionZone).toBeTruthy();
    expect(validateStaff({ ...saved, forgottenExitHours: "9.25" }, access).forgottenExitHours).toBeTruthy();
    expect(validateStaff({ ...saved, forgottenExitHours: "9.5" }, access).forgottenExitHours).toBeUndefined();
    expect(
      validateStaff({ ...saved, earlyArrivalProtectionHours: "25" }, access).earlyArrivalProtectionHours,
    ).toBeTruthy();
    expect(validateStaff({ ...saved, nightLateWindow: "0" }, access)).toEqual({});
  });

  it("does not judge company-wide rules this login cannot change", () => {
    const branch = staffAccess({ ...SERVER, companyWideRulesEditable: false });
    expect(validateStaff({ ...saved, lateWindow: "300", secondHalfStart: "" }, branch)).toEqual({});
  });
});

describe("what changed", () => {
  it("compares numbers as numbers and lists each change with its saved and new value", () => {
    expect(sameStaff({ ...saved, quarterDeduction: "0.250" }, saved)).toBe(true);
    expect(sameStaff({ ...saved, lateWindow: "" }, saved)).toBe(false);
    const changes = staffChanges({ ...saved, lateWindow: "45", attendanceMode: "simple" }, saved);
    expect(changes).toEqual([
      { key: "attendanceMode", label: "Attendance calculation mode", from: "Strict", to: "Simple", money: false },
      { key: "lateWindow", label: "Late window", from: "60 minutes", to: "45 minutes", money: true },
    ]);
  });
});

describe("Penalty Early Out", () => {
  const server: Partial<PayrollSettingsItem> = {
    ...SERVER,
    earlyOutPenaltyEnabled: false,
    earlyOutPenaltyMinutes: 75,
    earlyOutPenaltyDeduction: 0.25,
    earlyOutPenaltyFrom: "shift_end",
    earlyOutPenaltyInLatePool: false,
  };
  const was = staffDraftFrom(server);
  const can = staffAccess(server);

  it("is sent with all five keys when the server reports it, and listed as a pay change", () => {
    const draft = {
      ...was,
      earlyOutPenaltyEnabled: true,
      earlyOutPenaltyMinutes: "90",
      earlyOutPenaltyFrom: "deadline" as const,
    };
    const body = staffPayload(draft, was, carried, can);
    expect(body).toMatchObject({
      earlyOutPenaltyEnabled: true,
      earlyOutPenaltyMinutes: 90,
      earlyOutPenaltyDeduction: 0.25,
      earlyOutPenaltyFrom: "deadline",
      earlyOutPenaltyInLatePool: false,
    });
    const changes = staffChanges(draft, was);
    expect(changes.map((c) => [c.label, c.from, c.to, c.money])).toEqual([
      ["Penalty Early Out", "Off", "On", true],
      ["Penalty Early Out after", "75 minutes early", "90 minutes early", true],
      ["Penalty Early Out measured from", "the shift end", "the Early-Out deadline (end - grace)", true],
    ]);
  });

  it("is never sent by a branch login or to a backend that does not know it", () => {
    const draft = { ...was, earlyOutPenaltyEnabled: true };
    expect("earlyOutPenaltyEnabled" in staffPayload(draft, was, carried, { ...can, companyWideEditable: false })).toBe(
      false,
    );
    expect("earlyOutPenaltyEnabled" in staffPayload(saved, saved, carried, access)).toBe(false);
  });

  it("refuses minutes and deductions the server would refuse", () => {
    for (const [minutes, ok] of [
      ["0", false],
      ["721", false],
      ["7.5", false],
      ["", false],
      ["1", true],
      ["720", true],
    ] as const) {
      expect(!validateStaff({ ...was, earlyOutPenaltyMinutes: minutes }, can).earlyOutPenaltyMinutes).toBe(ok);
    }
    for (const [shift, ok] of [
      ["0", false],
      ["1.5", false],
      ["0.255", false],
      ["0.01", true],
      ["0.25", true],
      ["1", true],
    ] as const) {
      expect(!validateStaff({ ...was, earlyOutPenaltyDeduction: shift }, can).earlyOutPenaltyDeduction).toBe(ok);
    }
    expect(firstError(validateStaff({ ...was, earlyOutPenaltyMinutes: "0" }, can))).toMatch(
      /Penalty Early Out minutes/,
    );
  });
});

describe("Half Day when leaving before (2026-11-30)", () => {
  const server: Partial<PayrollSettingsItem> = { ...SERVER, earlyOutHalfDayBefore: "16:30" };
  const was = staffDraftFrom(server);
  const can = staffAccess(server);

  it("loads the time, sends it with the company-wide rules and lists a change as a pay change", () => {
    expect(was.earlyOutHalfDayBefore).toBe("16:30");
    const draft = { ...was, earlyOutHalfDayBefore: "16:00" };
    expect(staffPayload(draft, was, carried, can)).toMatchObject({ earlyOutHalfDayBefore: "16:00" });
    expect(staffChanges(draft, was).map((c) => [c.label, c.from, c.to, c.money])).toEqual([
      ["Half Day when leaving before", "16:30", "16:00", true],
    ]);
    // switched off = an empty time
    expect(staffPayload({ ...was, earlyOutHalfDayBefore: "" }, was, carried, can)).toMatchObject({
      earlyOutHalfDayBefore: "",
    });
    expect(staffChanges({ ...was, earlyOutHalfDayBefore: "" }, was)[0].to).toBe("Off");
  });

  it("is never sent by a branch login or to a backend that does not know it", () => {
    const branch = staffPayload(was, was, carried, { ...can, companyWideEditable: false });
    expect("earlyOutHalfDayBefore" in branch).toBe(false);
    expect("earlyOutHalfDayBefore" in staffPayload(saved, saved, carried, access)).toBe(false);
  });

  it("refuses a time that is not a clock time", () => {
    expect(validateStaff({ ...was, earlyOutHalfDayBefore: "16:30" }, can).earlyOutHalfDayBefore).toBeUndefined();
    expect(validateStaff({ ...was, earlyOutHalfDayBefore: "" }, can).earlyOutHalfDayBefore).toBeUndefined();
    expect(firstError(validateStaff({ ...was, earlyOutHalfDayBefore: "25:00" }, can))).toMatch(/Half Day leaving time/);
  });
});

describe("the staff next-morning cut-off", () => {
  const NEW = {
    ...SERVER,
    staffNextMorningEnabled: true,
    staffNextMorningCutoff: "06:00",
    staffNextMorningFrom: "2026-11-19",
  };
  const newSaved = staffDraftFrom(NEW);
  const newAccess = staffAccess(NEW);
  const context = { savedNextMorningFrom: "2026-11-19", today: "2026-11-20" };

  it("reads the switch, the time and the date from a newer server", () => {
    expect(newAccess.nextMorningReported).toBe(true);
    expect(newSaved).toMatchObject({
      nextMorningEnabled: true,
      nextMorningCutoff: "06:00",
      nextMorningFrom: "2026-11-19",
    });
    expect(staffDraftFrom({ ...NEW, staffNextMorningCutoff: "05:30:00" }).nextMorningCutoff).toBe("05:30");
  });

  it("wants a morning time, and a date that only moves later", () => {
    expect(validateStaff(newSaved, newAccess, context)).toEqual({});
    expect(validateStaff({ ...newSaved, nextMorningCutoff: "13:00" }, newAccess, context).nextMorningCutoff).toMatch(
      /morning time from 00:01 to 12:00/,
    );
    expect(validateStaff({ ...newSaved, nextMorningCutoff: "" }, newAccess, context).nextMorningCutoff).toBeTruthy();
    expect(validateStaff({ ...newSaved, nextMorningFrom: "2026-11-18" }, newAccess, context).nextMorningFrom).toMatch(
      /can only be moved later than 19 Nov 2026/,
    );
    expect(
      validateStaff({ ...newSaved, nextMorningFrom: "2026-12-01" }, newAccess, context).nextMorningFrom,
    ).toBeUndefined();
    expect(validateStaff({ ...newSaved, nextMorningFrom: "" }, newAccess, context).nextMorningFrom).toMatch(
      /Pick the date/,
    );
    // a date set for the first time: today or later
    expect(nextMorningErrors({ ...newSaved, nextMorningFrom: "2026-11-01" }, "", "2026-11-20").nextMorningFrom).toMatch(
      /today or a later date/,
    );
    expect(nextMorningErrors({ ...newSaved, nextMorningFrom: "2026-11-20" }, "", "2026-11-20")).toEqual({});
    // a moved date: later than the saved one is not enough, it must not be before today either (the server refuses it)
    expect(
      nextMorningErrors({ ...newSaved, nextMorningFrom: "2026-11-15" }, "2026-11-10", "2026-11-20").nextMorningFrom,
    ).toMatch(/today or a later date/);
    expect(nextMorningErrors({ ...newSaved, nextMorningFrom: "2026-11-20" }, "2026-11-10", "2026-11-20")).toEqual({});
    // an unchanged date in the past is fine: nothing moves
    expect(nextMorningErrors({ ...newSaved, nextMorningFrom: "2026-11-10" }, "2026-11-10", "2026-11-20")).toEqual({});
    // an older server: nothing to check
    expect(validateStaff({ ...saved, nextMorningCutoff: "nonsense" }, access, context)).toEqual({});
    expect(firstError(validateStaff({ ...newSaved, nextMorningCutoff: "13:00" }, newAccess, context))).toMatch(
      /Next-morning cut-off/,
    );
  });

  it("sends the switch and the time when the server reports them, and the date only when it moved", () => {
    const body = staffPayload({ ...newSaved, nextMorningCutoff: "05:30" }, newSaved, carried, newAccess);
    expect(body).toMatchObject({ staffNextMorningEnabled: true, staffNextMorningCutoff: "05:30" });
    expect("staffNextMorningFrom" in body).toBe(false);
    const moved = staffPayload({ ...newSaved, nextMorningFrom: "2026-12-01" }, newSaved, carried, newAccess);
    expect(moved.staffNextMorningFrom).toBe("2026-12-01");
    // an older server never gets them
    const old = staffPayload(saved, saved, carried, access);
    expect(Object.keys(old).some((k) => k.startsWith("staffNextMorning"))).toBe(false);
  });

  it("never sends them for a branch login (a company-wide rule the server would refuse with 403)", () => {
    const branch = staffPayload({ ...newSaved, nextMorningCutoff: "05:30", lateWindow: "45" }, newSaved, carried, {
      ...newAccess,
      companyWideEditable: false,
    });
    expect(Object.keys(branch).some((k) => k.startsWith("staffNextMorning"))).toBe(false);
    expect(branch.lastPunchPostShiftGraceHours).toBeDefined(); // the branch's own settings are still saved
  });

  it("lists the changes for the confirm dialog, marked as pay", () => {
    const changes = staffChanges({ ...newSaved, nextMorningEnabled: false, nextMorningFrom: "2026-12-01" }, newSaved);
    expect(changes.map((c) => [c.label, c.from, c.to, c.money])).toEqual([
      ["Next-morning cut-off", "On", "Off", true],
      ["Next-morning cut-off applies from", "19 Nov 2026", "1 Dec 2026", true],
    ]);
  });
});
