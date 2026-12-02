import { describe, expect, it } from "vitest";
import {
  normalizeBalanceRow,
  normalizeClaim,
  normalizeLedgerRow,
  type HolidayWorkMonthDay,
} from "@/lib/api-client/custom-hooks";
import { claim } from "../fixtures";
import {
  OUTCOME_OPTIONS,
  canPlaceBirthday,
  claimAmountText,
  claimDateDetail,
  claimEffectText,
  claimStatusText,
  dayCounts,
  groupWeeks,
  DELETE_BLOCKED,
  deleteTitle,
  inMonth,
  ledgerSourceText,
  offDayText,
  outcomeOf,
  outcomeText,
  overtimeText,
  previousSunday,
  raisedByText,
  signedShifts,
  stepMonth,
  stripDayText,
  stripKindsText,
  windowWhen,
  kindFromSelect,
  kindParamOf,
  kindSelectValue,
  redeemedText,
  requestState,
  statusParamOf,
  submittedText,
} from "./claims-logic";
import { claimsMonthOf, pendingHint } from "./ClaimsPart";
import { LEAVE_URL_DEFAULTS } from "./leave-url";
import { switchQuery } from "@/components/ui/subtab-nav";
import { LEAVE_OWN_KEYS, claimLink, creditLink, balanceLink, monthChoice, monthChoiceLabel } from "./leave-url";
import { checkUseBalance } from "./UseBalanceDialog";

// The pure rules of the claim workflow's pages (Compensation Leave B), the birthday outcomes (C) and the announcements
// list (A), and the readers that turn what the server sends into what the pages show.

describe("the Raise strip", () => {
  it("opens on the previous Sunday: the latest one strictly before today", () => {
    expect(previousSunday("2026-10-14")).toBe("2026-10-11"); // a Wednesday
    expect(previousSunday("2026-10-12")).toBe("2026-10-11"); // a Monday
    expect(previousSunday("2026-10-11")).toBe("2026-10-04"); // a Sunday is still being worked
    expect(previousSunday("2026-11-01")).toBe("2026-10-25"); // across a month
  });

  it("groups the days by their week, in order", () => {
    const day = (date: string, weekLabel: string): HolidayWorkMonthDay => ({
      date,
      kind: "sunday",
      holidayName: null,
      weekLabel,
      worked: 0,
      eligible: 0,
      claimed: { pending: 0, approved: 0 },
    });
    const weeks = groupWeeks([day("2026-10-02", "Week 1"), day("2026-10-04", "Week 1"), day("2026-10-11", "Week 2")]);
    expect(weeks.map((w) => [w.label, w.days.map((d) => d.date)])).toEqual([
      ["Week 1", ["2026-10-02", "2026-10-04"]],
      ["Week 2", ["2026-10-11"]],
    ]);
    expect(groupWeeks([])).toEqual([]);
  });

  it("says how many worked and the claims of a day", () => {
    const counts = dayCounts({
      date: "2026-10-11",
      kind: "sunday",
      holidayName: null,
      weekLabel: "Week 2",
      worked: 3,
      eligible: 2,
      claimed: { pending: 1, approved: 0 },
    });
    expect(counts).toEqual({ worked: "3 worked · 2 to claim", claims: "1 waiting" });
  });

  it("steps months across a year, and knows the month of a day", () => {
    expect(stepMonth(1, 2026, -1)).toEqual({ month: 12, year: 2025 });
    expect(stepMonth(12, 2026, 1)).toEqual({ month: 1, year: 2027 });
    expect(stepMonth(10, 2026, 0)).toEqual({ month: 10, year: 2026 });
    expect(inMonth("2026-10-11", 10, 2026)).toBe(true);
    expect(inMonth("2026-10-11", 9, 2026)).toBe(false);
    expect(inMonth("", 10, 2026)).toBe(false);
  });
});

describe("a claim in words", () => {
  it("names what was claimed, per kind", () => {
    expect(claimAmountText(claim(1, { kind: "ot_allowance", minutes: 30 }))).toBe("30 min late-in");
    expect(claimAmountText(claim(1, { kind: "ot_allowance", minutes: null }))).toBe("Late-in allowance");
    expect(claimAmountText(claim(1, { kind: "ot_shift", shifts: 0.75 }))).toBe("0.75 shifts");
    expect(claimAmountText(claim(1, { kind: "birthday", shifts: 1 }))).toBe("1 shift");
  });

  it("says who raised it", () => {
    expect(raisedByText(claim(1, { raisedByRole: "employee", requestedBy: "Asha" }))).toBe("Employee (app)");
    expect(raisedByText(claim(1, { raisedByRole: "hr", requestedBy: "Meena" }))).toBe("HR (Meena)");
    expect(raisedByText(claim(1, { raisedByRole: "hr", requestedBy: null }))).toBe("HR");
  });

  it("puts the OT times in a sentence, the next day included", () => {
    expect(
      overtimeText({
        date: "2026-10-05",
        shiftEnd: "17:30",
        lastPunch: "02:10",
        lastPunchNextDay: true,
        extraMinutes: 520,
      }),
    ).toBe("Shift end 17:30, last punch 02:10 next day, 8 h 40 min past the shift end");
    expect(overtimeText(null)).toBeNull();
    expect(claimDateDetail(claim(1, { kind: "holiday_work", dayKind: "holiday", holidayName: "Diwali" }))).toBe(
      "Holiday: Diwali",
    );
    expect(claimDateDetail(claim(1, { kind: "birthday" }))).toBe("Worked on the birthday");
    expect(claimDateDetail(claim(1, { kind: "use_balance" }))).toBe("Day off from the balance");
  });

  it("says where it stands", () => {
    expect(claimStatusText(claim(1, { status: "approved" }))).toBe("Approved");
    expect(claimStatusText(claim(1, { status: "rejected" }))).toBe("Rejected");
    expect(claimStatusText(claim(1, { status: "pending", approval: null }))).toBe("Waiting for HOD");
  });

  it("says what it did to the balance, per kind and status", () => {
    expect(claimEffectText(claim(1, { status: "rejected" }))).toBe("Rejected: nothing was credited.");
    expect(claimEffectText(claim(1, { status: "pending" }))).toBe(
      "Nothing is credited until the Department Head approves it.",
    );
    expect(claimEffectText(claim(1, { status: "pending", kind: "use_balance" }))).toMatch(/Nothing is taken off/);
    expect(
      claimEffectText(
        claim(1, {
          status: "approved",
          ledger: { id: 9, type: "credit", shifts: 1, date: "2026-10-12", source: "holiday_work" },
        }),
      ),
    ).toBe("1 shift added to the balance on 12 Oct 2026.");
    expect(claimEffectText(claim(1, { status: "approved", kind: "ot_allowance", appliesOn: "2026-10-08" }))).toBe(
      "Applied as a late-in allowance on Thu, 8 Oct 2026 (the next working day).",
    );
    expect(claimEffectText(claim(1, { status: "approved", kind: "ot_allowance" }))).toMatch(/next working day after/);
    expect(
      claimEffectText(claim(1, { status: "approved", kind: "use_balance", shifts: 0.5, workDate: "2026-10-16" })),
    ).toBe("0.50 shifts taken off the balance for Fri, 16 Oct 2026.");
  });
});

describe("the ledger in words", () => {
  it("names where an entry came from", () => {
    expect(ledgerSourceText({ source: "birthday", type: "credit" })).toBe("Birthday credit (worked on the birthday)");
    expect(ledgerSourceText({ source: "ot_shift", type: "credit" })).toMatch(/OT shift credit, Type 2/);
    expect(ledgerSourceText({ source: "redemption", type: "debit", claim: null })).toBe(
      "Redeemed as a day off (by HR)",
    );
    expect(ledgerSourceText({ source: "redemption", type: "debit", claim: { id: 4 } })).toMatch(/request approved/);
    expect(ledgerSourceText({ source: "legacy_credit", type: "debit" })).toBe("Earlier Alternative-Day credit used");
    expect(ledgerSourceText({ source: "other", type: "credit", sourceLabel: "Correction" })).toBe("Correction");
    expect(signedShifts({ type: "credit", shifts: 1 })).toBe("+1");
    expect(signedShifts({ type: "debit", shifts: 0.5 })).toBe("−0.50");
  });
});

describe("the Compensation Leave subtabs keep their own filters", () => {
  it("leaves the announcements' month behind when Sunday & holiday work opens, and gives it back", () => {
    const kept: Record<string, string> = {};
    expect(switchQuery("wmonth=10&wyear=2026", "announcements", "holiday-work", LEAVE_OWN_KEYS, kept)).toBe("");
    expect(switchQuery("hkind=birthday", "holiday-work", "announcements", LEAVE_OWN_KEYS, kept)).toBe(
      "wmonth=10&wyear=2026",
    );
    expect(LEAVE_OWN_KEYS["holiday-work"]).toEqual(expect.arrayContaining(["hdate", "balq", "lmonth", "rmonth"]));
    expect(LEAVE_OWN_KEYS.birthdays).toEqual(expect.arrayContaining(["bperiod", "boutcome"]));
    expect(LEAVE_OWN_KEYS.birthdays).not.toContain("balq");
  });
});

describe("birthdays and announcements", () => {
  it("reads a birthday's outcome, and the older backend's `benefits` when there is none", () => {
    expect(outcomeOf({ outcome: "credit_claimable", benefits: true })).toBe("credit_claimable");
    expect(outcomeOf({ outcome: null, benefits: true })).toBe("old_rule");
    expect(outcomeOf({ benefits: false })).toBe("not_eligible");
  });

  it("offers Choose date for employee only on the server's canPlace (no more credits to claim)", () => {
    expect(canPlaceBirthday({ canPlace: true })).toBe(true);
    expect(canPlaceBirthday({ canPlace: false })).toBe(false);
    expect(canPlaceBirthday({})).toBe(false); // an older backend sends none
  });

  it("names the Birthday Compensation outcomes in sentence case, and the filter offers them, not a credit to claim", () => {
    expect(
      outcomeText({ outcome: "comp_to_place", outcomeLabel: "Worked: Birthday Compensation to place", benefits: true }),
    ).toBe("Worked: birthday compensation to place");
    expect(outcomeText({ outcome: "comp_placed", benefits: true })).toBe("Birthday compensation placed");
    expect(outcomeText({ outcome: "comp_lapsed", benefits: true })).toBe("Birthday compensation lapsed");
    // a value this build does not know keeps the server's words
    expect(outcomeText({ outcome: "brand_new" as never, outcomeLabel: "Something new", benefits: true })).toBe(
      "Something new",
    );
    const values = OUTCOME_OPTIONS.map((o) => o.value);
    expect(values).toEqual(expect.arrayContaining(["comp_to_place", "comp_placed", "comp_lapsed", "credit_pending"]));
    expect(values).not.toContain("credit_claimable");
    expect(values).not.toContain("credit_rejected");
    expect(OUTCOME_OPTIONS.map((o) => o.label).join(" ")).not.toContain("credit to claim");
  });

  it("says when an announcement is", () => {
    expect(windowWhen("2026-10-14", "2026-10-14")).toBe("today");
    expect(windowWhen("2026-10-20", "2026-10-14")).toBe("upcoming");
    expect(windowWhen("2026-10-10", "2026-10-14")).toBe("past");
  });
});

describe("the addresses of the lists", () => {
  it("reads the month of a list: the current one, a chosen one, or every month", () => {
    expect(monthChoice("", "", "2026-10-14")).toEqual({ all: false, month: 10, year: 2026 });
    expect(monthChoice("9", "2025", "2026-10-14")).toEqual({ all: false, month: 9, year: 2025 });
    expect(monthChoice("all", "", "2026-10-14")).toEqual({ all: true, month: null, year: null });
    expect(monthChoice("all", "", "2026-10-14", false)).toEqual({ all: false, month: 10, year: 2026 });
    expect(monthChoiceLabel({ all: true, month: null, year: null })).toBe("every month");
    expect(monthChoiceLabel({ all: false, month: 9, year: 2026 })).toBe("September 2026");
  });

  it("links a claim, a credit and a balance to each other", () => {
    const base = "/hr/compensation/compensation-leave/holiday-work";
    expect(claimLink(3005, 13)).toBe(`${base}/claims?hmonth=all&hkind=all&hemp=13&hclaim=3005`);
    expect(creditLink(13, 3005)).toBe(`${base}/credits?lmonth=all&lemp=13&lclaim=3005`);
    expect(creditLink(13)).toBe(`${base}/credits?lmonth=all&lemp=13`);
    expect(balanceLink(13)).toBe(`${base}/balance?balemp=13`);
  });
});

describe("Use balance", () => {
  it("needs a real day, shifts the balance covers and a reason", () => {
    expect(checkUseBalance({ date: "", shifts: null, reason: "" }, 1)).toMatchObject({
      ok: false,
      dateProblem: "Choose the day off.",
      shiftsProblem: "Choose how many shifts.",
    });
    expect(checkUseBalance({ date: "2026-02-30", shifts: 0.5, reason: "x" }, 1).dateProblem).toBe(
      "Enter a valid date.",
    );
    expect(checkUseBalance({ date: "2026-10-20", shifts: 1, reason: "x" }, 0.5).shiftsProblem).toBe(
      "More than the available balance (0.50).",
    );
    expect(checkUseBalance({ date: "2026-10-20", shifts: 0.5, reason: "  " }, 1).reasonProblem).toMatch(
      /Give a reason/,
    );
    expect(checkUseBalance({ date: "2026-10-20", shifts: 0.5, reason: "Family function" }, 1).ok).toBe(true);
  });
});

describe("reading what the server sends", () => {
  it("reads a claim of any kind, with the older keys and the defaults", () => {
    const c = normalizeClaim({
      id: "12",
      kind: "ot_shift",
      date: "2026-10-05",
      employee: { id: 13, name: "Chitra Devi", code: "E13", department: "Cutting" },
      shifts: "0.5",
      status: "approved",
      raisedByRole: "employee",
      overtime: {
        date: "2026-10-05",
        shiftEndTime: "17:30",
        lastPunchOut: "02:10",
        lastPunchNextDay: true,
        otMinutes: 520,
      },
      ledgerEntry: { id: 15, entryType: "credit", shifts: 0.5, date: "2026-10-06", source: "ot_shift" },
    });
    expect(c).toMatchObject({
      id: 12,
      kind: "ot_shift",
      workDate: "2026-10-05",
      employeeId: 13,
      employeeName: "Chitra Devi",
      employeeCode: "E13",
      department: "Cutting",
      shifts: 0.5,
      status: "approved",
      raisedByRole: "employee",
      credited: true,
      ledger: { id: 15, type: "credit", shifts: 0.5, date: "2026-10-06", source: "ot_shift" },
      overtime: { shiftEnd: "17:30", lastPunch: "02:10", lastPunchNextDay: true, extraMinutes: 520 },
    });
    const bare = normalizeClaim({ id: 1, workDate: "2026-10-11", status: "weird" });
    expect(bare).toMatchObject({
      kind: "holiday_work",
      status: "pending",
      raisedByRole: "hr",
      ledger: null,
      approval: null,
    });
  });

  it("reads a balance row: the four figures, `balance` standing in for `available`", () => {
    expect(
      normalizeBalanceRow({
        employeeId: 21,
        employeeCode: "E21",
        employeeName: "Fara",
        department: "Cutting",
        balance: 1.5,
      }),
    ).toMatchObject({ employeeId: 21, earned: 0, used: 0, pending: 0, available: 1.5, lastActivity: null });
  });

  it("reads a ledger row, its claim and whether it counts", () => {
    const r = normalizeLedgerRow({
      id: 7,
      entryType: "debit",
      shifts: 0.5,
      date: "2026-10-09",
      source: "redemption",
      employee: { id: 21, name: "Fara Khan", employeeCode: "E21" },
      claim: { id: 3007, kind: "use_balance", status: "approved" },
      counted: false,
    });
    expect(r).toMatchObject({
      id: 7,
      type: "debit",
      employeeId: 21,
      employeeCode: "E21",
      claim: { id: 3007, kind: "use_balance", status: "approved" },
      counted: false,
    });
  });
});

describe("an off Saturday (an employee's own Saturday off, claimable like a Sunday)", () => {
  const day = (over: Partial<HolidayWorkMonthDay>): HolidayWorkMonthDay => ({
    date: "2026-10-10",
    kind: "sunday",
    holidayName: null,
    weekLabel: "Week 2",
    worked: 0,
    eligible: 0,
    claimed: { pending: 0, approved: 0 },
    ...over,
  });

  it("is named Off Saturday everywhere, never a company holiday", () => {
    expect(offDayText("off_saturday", "Off Saturday")).toBe("Off Saturday");
    expect(offDayText("sunday", null)).toBe("Sunday");
    expect(offDayText("holiday", "Diwali")).toBe("Holiday: Diwali");
    expect(offDayText("holiday", null)).toBe("Holiday");
    expect(stripDayText(day({ kind: "off_saturday" }))).toBe("Off Saturday");
    expect(stripDayText(day({ kind: "holiday", holidayName: null }))).toBe("Company holiday");
    expect(stripDayText(day({ kind: "holiday", holidayName: "Diwali" }))).toBe("Diwali");
    expect(claimDateDetail(claim(1, { dayKind: "off_saturday", holidayName: "Off Saturday" }))).toBe("Off Saturday");
    expect(claimDateDetail(claim(1, { dayKind: "holiday", holidayName: "Diwali" }))).toBe("Holiday: Diwali");
    expect(claimDateDetail(claim(1))).toBe("Sunday");
  });

  it("is counted apart in the strip's summary", () => {
    const sun = day({ kind: "sunday" });
    expect(stripKindsText([sun, sun])).toBe("2 Sundays");
    expect(stripKindsText([sun, day({ kind: "holiday" })])).toBe("1 Sunday and 1 holiday");
    expect(stripKindsText([sun, day({ kind: "off_saturday" })])).toBe("1 Sunday and 1 off Saturday");
    expect(
      stripKindsText([sun, day({ kind: "holiday" }), day({ kind: "off_saturday" }), day({ kind: "off_saturday" })]),
    ).toBe("1 Sunday, 1 holiday and 2 off Saturdays");
  });

  it("is kept by the readers of the server's answers (an older reader turned it into a Sunday)", () => {
    const read = normalizeClaim({ id: 1, kind: "holiday_work", dayKind: "off_saturday", holidayName: "Off Saturday" });
    expect(read.dayKind).toBe("off_saturday");
    expect(normalizeClaim({ id: 2, dayKind: "holiday" }).dayKind).toBe("holiday");
    expect(normalizeClaim({ id: 3 }).dayKind).toBe("sunday");
  });
});

describe("the waiting tile's hint", () => {
  const summary = (pendingCreditShifts: number | null, pendingUseShifts: number | null, pendingShifts = 0) => ({
    byStatus: {},
    byKind: {},
    pendingShifts,
    approvedShifts: 0,
    creditedShifts: 0,
    pendingCreditShifts,
    pendingUseShifts,
  });

  it("writes both numbers the same way, with two decimals, and says none when no credit waits", () => {
    expect(pendingHint(summary(1, 0.5))).toBe("1.00 in · 0.50 out");
    expect(pendingHint(summary(1.5, 0.5))).toBe("1.50 in · 0.50 out");
    expect(pendingHint(summary(0, 0.5))).toBe("none in · 0.50 out");
    expect(pendingHint(summary(1.75, 0))).toBe("1.75 shifts to add");
    // an older backend: the one total
    expect(pendingHint(summary(null, null, 2))).toBe("2 shifts");
    expect(pendingHint(undefined)).toBe("0 shifts");
  });
});

describe("an announcement that cannot be removed", () => {
  it("says why on its Delete: the pause, the server's reason, or a plain sentence", () => {
    const row = { date: "2026-10-10", canDelete: false, deleteBlockedReason: "Payroll for October 2026 is done." };
    expect(deleteTitle(row, false, "Paused")).toBe("Payroll for October 2026 is done.");
    expect(deleteTitle({ ...row, deleteBlockedReason: null }, false, "Paused")).toBe(DELETE_BLOCKED);
    expect(deleteTitle({ ...row, deleteBlockedReason: undefined }, false, "Paused")).toBe(
      "This announcement cannot be removed.",
    );
    expect(deleteTitle(row, true, "Paused")).toBe("Paused");
    expect(deleteTitle({ ...row, canDelete: true }, false, "Paused")).toBe(
      "Delete the announcement of Sat, 10 Oct 2026",
    );
  });
});

describe("Applied and Redeemed (owner 2026-12-02)", () => {
  it('ask for Sunday / holiday work by default, every kind with "all", and the status of each list', () => {
    expect(kindParamOf("")).toBe("holiday_work");
    expect(kindParamOf("all")).toBeUndefined();
    expect(kindParamOf("use_balance")).toBe("use_balance");
    expect(kindSelectValue("")).toBe("holiday_work");
    expect(kindSelectValue("all")).toBe("");
    expect(kindFromSelect("")).toBe("all");
    expect(kindFromSelect("holiday_work")).toBe("");
    expect(statusParamOf("applied", "all")).toBe("applied");
    expect(statusParamOf("applied", "rejected")).toBe("rejected");
    expect(statusParamOf("applied", "approved")).toBe("applied");
    expect(statusParamOf("redeemed", "pending")).toBe("approved");
  });

  it("open on the month of the day picked on Available, else the strip's month, else this month", () => {
    const lu = { ...LEAVE_URL_DEFAULTS };
    expect(claimsMonthOf(lu, "2026-10-14")).toEqual({ all: false, month: 10, year: 2026 });
    expect(claimsMonthOf({ ...lu, hdate: "2026-09-20" }, "2026-10-14")).toEqual({ all: false, month: 9, year: 2026 });
    expect(claimsMonthOf({ ...lu, rmonth: "8", ryear: "2026" }, "2026-10-14")).toEqual({
      all: false,
      month: 8,
      year: 2026,
    });
    expect(claimsMonthOf({ ...lu, hmonth: "all", hdate: "2026-09-20" }, "2026-10-14")).toEqual({
      all: true,
      month: null,
      year: null,
    });
  });

  it("link an approved claim to Redeemed and any other to Applied, every kind", () => {
    const base = "/hr/compensation/compensation-leave/holiday-work";
    expect(claimLink(3002, 24, "approved")).toBe(`${base}/redeemed?hmonth=all&hkind=all&hemp=24&hclaim=3002`);
    expect(claimLink(3001, 23, "pending")).toBe(`${base}/claims?hmonth=all&hkind=all&hemp=23&hclaim=3001`);
  });

  it("say who sent a request, and where it waits", () => {
    expect(submittedText(claim(1))).toBe("HR: Meena");
    expect(submittedText(claim(1, { raisedByRole: "employee", requestedBy: "Asha" }))).toBe("Employee (app): Worker 1");
    expect(
      submittedText(
        claim(1, { compDetail: { type: "sunday_work", submittedBy: { name: "Asha K", role: "employee" } } }),
      ),
    ).toBe("Employee (app): Asha K");
    expect(requestState(claim(1))).toEqual({
      text: "Waiting for the Department Head",
      tone: "indigo",
      lines: ["Department Head: Suresh Raj"],
    });
    expect(requestState(claim(1, { hrStep: true, stage: "hr" })).text).toBe("Waiting for HR");
    expect(
      requestState(
        claim(1, {
          status: "rejected",
          reviewedBy: "Suresh Raj",
          reviewedAt: "2026-10-12T05:30:00+00:00",
          reviewComment: "Not authorised",
        }),
      ),
    ).toEqual({ text: "Rejected", tone: "rose", lines: ["By Suresh Raj, 12 Oct 2026, 11:00 am", "“Not authorised”"] });
    expect(
      requestState(claim(1, { status: "rejected", compDetail: { type: "sunday_work", status: "expired", trail: [] } })),
    ).toEqual({ text: "Expired", tone: "slate", lines: ["Cancelled when its claim window ended"] });
  });

  it("say what an approved request gave", () => {
    expect(redeemedText(claim(1, { status: "approved", useDate: "2026-10-20", useShifts: 1 }))).toBe(
      "Day off on 20 Oct 2026 · 1.00 shift",
    );
    expect(
      redeemedText(
        claim(1, {
          status: "approved",
          shifts: 1,
          ledger: { id: 9, type: "credit", shifts: 1, date: "2026-10-12", source: "holiday_work" },
          placed: 0.5,
          leftToPlace: 0.5,
        }),
      ),
    ).toBe("Added to the balance on 12 Oct 2026 · 0.50 placed as a day off, 0.50 left");
    expect(redeemedText(claim(1, { kind: "use_balance", workDate: "2026-10-16", shifts: 0.5 }))).toBe(
      "Day off on 16 Oct 2026 · 0.50 shift",
    );
  });
});
