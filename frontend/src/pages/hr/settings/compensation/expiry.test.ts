import { describe, expect, it } from "vitest";
import {
  EXPIRY_DEFAULTS,
  claimDeadlineText,
  claimWindow,
  expiryActive,
  expiryChanges,
  expiryDraftFrom,
  expiryExamples,
  expiryInput,
  firstExpiryProblem,
  ruleOf,
  sameExpiry,
  typesText,
  validateExpiry,
  validityText,
  type ExpiryDraft,
} from "./expiry";

// Settings -> Compensation -> Claim window & expiry (owner briefs 2026-12-01 and 2026-12-02): the window worked out in the
// browser for the live example (the claim deadline, the days it is used on), the checks, the request and the confirm
// dialog's lines.

const base = (): ExpiryDraft => expiryDraftFrom(EXPIRY_DEFAULTS)!;
const draft = (over: Partial<ExpiryDraft> = {}): ExpiryDraft => ({ ...base(), ...over });
const rule = (over: Partial<ExpiryDraft> = {}) => ruleOf(draft(over));
/** The window of a date the test knows is valid. */
const win = (earned: string, r: ReturnType<typeof ruleOf>) => claimWindow(earned, r)!;

describe("the defaults (owner brief 2026-12-02)", () => {
  it("claim until the 8th of the next month, with the carry-forward off", () => {
    expect(base()).toMatchObject({ claimUntilDay: "8", carryForwardEnabled: false, validity: "month", enabled: true });
  });
});

describe("the claim window", () => {
  it("is claimed until day 8 of the next month and used on a day of the earned month", () => {
    expect(win("2026-11-12", rule())).toEqual({
      useFrom: "2026-11-01",
      useUntil: "2026-11-30",
      claimBy: "2026-12-08",
      carried: false,
    });
    // a month-end earning is no different while the carry-forward is off
    expect(win("2026-11-30", rule())).toEqual({
      useFrom: "2026-11-01",
      useUntil: "2026-11-30",
      claimBy: "2026-12-08",
      carried: false,
    });
    // December into January of the next year
    expect(win("2026-12-31", rule()).claimBy).toBe("2027-01-08");
  });

  it("with deadline 0 must be claimed by the end of the earned month", () => {
    expect(win("2026-11-12", rule({ claimUntilDay: "0" }))).toMatchObject({
      useUntil: "2026-11-30",
      claimBy: "2026-11-30",
    });
    expect(win("2027-02-10", rule({ claimUntilDay: "0" })).claimBy).toBe("2027-02-28");
  });

  it("with the carry-forward on, lets a month-end earning be used into the next month, never claimed before its last day", () => {
    const carry = rule({ carryForwardEnabled: true });
    expect(win("2026-11-29", carry)).toEqual({
      useFrom: "2026-11-01",
      useUntil: "2026-12-02",
      claimBy: "2026-12-08",
      carried: true,
    });
    expect(win("2026-11-28", carry).carried).toBe(false);
    // a February without the 29th never carries; a leap-year 29 Feb does
    expect(win("2027-02-28", carry).carried).toBe(false);
    expect(win("2028-02-29", carry).useUntil).toBe("2028-03-02");
    // deadline 0 with the carry-forward: it can still be claimed until the last day it can be used on
    expect(win("2026-11-30", rule({ carryForwardEnabled: true, claimUntilDay: "0" })).claimBy).toBe("2026-12-02");
  });

  it("follows the typed days", () => {
    expect(win("2026-11-12", rule({ claimUntilDay: "5" })).claimBy).toBe("2026-12-05");
    expect(
      win("2026-11-25", rule({ carryForwardEnabled: true, carryFromDay: "25", carryUntilDay: "5" })).useUntil,
    ).toBe("2026-12-05");
  });

  it("with the days rule is claimed that many days after the earned day, and used on a day of its month", () => {
    expect(win("2026-11-12", rule({ validity: "days", validityDays: "30" }))).toEqual({
      useFrom: "2026-11-01",
      useUntil: "2026-11-30",
      claimBy: "2026-12-12",
      carried: false,
    });
    expect(win("2026-12-25", rule({ validity: "days", validityDays: "10" })).claimBy).toBe("2027-01-04");
  });

  it("uses the default for a box that cannot be read, and gives nothing for a date that cannot be read", () => {
    expect(ruleOf(draft({ claimUntilDay: "", validityDays: "x" }))).toMatchObject({
      claimUntilDay: 8,
      validityDays: 30,
    });
    expect(claimWindow("2026-02-30", rule())).toBeNull();
  });
});

describe("the live example", () => {
  it("says until when each example day can be claimed, and on which days it is used", () => {
    const lines = expiryExamples(base()).map((x) => `${x.label} -> ${x.result}`);
    expect(lines).toEqual([
      "Earned 12 Nov 2026 -> claim by 8 Dec 2026, use on a November day",
      "Earned 30 Nov 2026 -> claim by 8 Dec 2026, use on a November day",
      "Earned 28 Feb 2027 -> claim by 8 Mar 2027, use on a February day",
    ]);
    expect(expiryExamples(base()).every((x) => x.note === null)).toBe(true);
  });

  it("shows the end-of-month case with 0, and the carry-forward when it is on", () => {
    const zero = expiryExamples(draft({ claimUntilDay: "0" }));
    expect(zero.map((x) => x.result)).toEqual([
      "claim by 30 Nov 2026, use on a November day",
      "claim by 30 Nov 2026, use on a November day",
      "claim by 28 Feb 2027, use on a February day",
    ]);
    expect(zero[0].note).toBe("Claim deadline 0: it must be claimed by the end of the month it was earned in.");
    const carry = expiryExamples(draft({ carryForwardEnabled: true }));
    expect(carry[1]).toMatchObject({
      result: "claim by 8 Dec 2026, use from 1 Nov 2026 to 2 Dec 2026",
      note: "A month-end day: it can also be used until day 2 of the next month.",
      tone: "info",
    });
    expect(carry[2].note).toContain(
      "February 2027 has no day 29, so the 28th is not a month-end day: no carry-forward.",
    );
  });

  it("follows the days rule, and leaves out the used days when they are not checked", () => {
    const days = expiryExamples(draft({ validity: "days", validityDays: "15", useDayInWindow: false }));
    expect(days.map((x) => x.result)).toEqual(["claim by 27 Nov 2026", "claim by 15 Dec 2026", "claim by 15 Mar 2027"]);
  });

  it("never expires while the rule is off, or for a day before 'applies from'", () => {
    expect(expiryExamples(draft({ enabled: false })).map((x) => x.result)).toEqual([
      "never expires",
      "never expires",
      "never expires",
    ]);
    const from = expiryExamples(draft({ appliesFrom: "2026-12-01" }));
    expect(from[0]).toMatchObject({
      result: "never expires",
      note: "Earned before 1 Dec 2026, so the rule does not apply to it.",
    });
    expect(from[2].result).toBe("claim by 8 Mar 2027, use on a February day");
  });
});

describe("which controls act", () => {
  it("greys out everything under the master switch, and the deadline and carry-forward outside the month rule", () => {
    expect(expiryActive(base())).toEqual({
      validity: true,
      days: false,
      claimUntil: true,
      carry: true,
      carryDays: false,
    });
    expect(expiryActive(draft({ carryForwardEnabled: true }))).toMatchObject({ carry: true, carryDays: true });
    expect(expiryActive(draft({ validity: "days" }))).toEqual({
      validity: true,
      days: true,
      claimUntil: false,
      carry: false,
      carryDays: false,
    });
    expect(expiryActive(draft({ enabled: false }))).toEqual({
      validity: false,
      days: false,
      claimUntil: false,
      carry: false,
      carryDays: false,
    });
  });
});

describe("the checks", () => {
  it("checks only the boxes in use", () => {
    expect(validateExpiry(base())).toEqual({});
    expect(validateExpiry(draft({ validityDays: "" }))).toEqual({});
    expect(validateExpiry(draft({ validity: "days", validityDays: "" })).validityDays).toBe("Enter a number.");
    expect(validateExpiry(draft({ validity: "days", validityDays: "367" })).validityDays).toBe(
      "Must be from 1 to 366.",
    );
    // the carry-forward's days only while it is on
    expect(validateExpiry(draft({ carryUntilDay: "29" }))).toEqual({});
    expect(validateExpiry(draft({ carryForwardEnabled: true, carryUntilDay: "29" })).carryUntilDay).toBe(
      "Must be from 1 to 28.",
    );
    expect(validateExpiry(draft({ enabled: false, claimUntilDay: "abc" }))).toEqual({});
  });

  it("takes a claim deadline from 0 to 28", () => {
    expect(validateExpiry(draft({ claimUntilDay: "0" }))).toEqual({});
    expect(validateExpiry(draft({ claimUntilDay: "28" }))).toEqual({});
    expect(validateExpiry(draft({ claimUntilDay: "29" })).claimUntilDay).toBe("Must be from 0 to 28.");
    expect(validateExpiry(draft({ claimUntilDay: "" })).claimUntilDay).toBe("Enter a number.");
    expect(validateExpiry(draft({ claimUntilDay: "29", validity: "days" }))).toEqual({});
    expect(firstExpiryProblem(validateExpiry(draft({ claimUntilDay: "40" })))).toBe(
      "Claim window & expiry, Claim deadline: Must be from 0 to 28.",
    );
  });

  it("refuses a carry-forward from the 1st, no kind at all, and a date that cannot be read", () => {
    const carry = { carryForwardEnabled: true };
    expect(validateExpiry(draft({ ...carry, carryFromDay: "1" })).carryFromDay).toMatch(
      /from the 1st would carry the whole month/,
    );
    expect(validateExpiry(draft({ ...carry, carryFromDay: "32" })).carryFromDay).toBe("Must be from 1 to 31.");
    const none = { otAllowance: false, otShift: false, holidayWork: false, balance: false };
    expect(validateExpiry(draft({ types: none })).types).toMatch(/Tick at least one kind/);
    expect(validateExpiry(draft({ types: none, enabled: false }))).toEqual({});
    expect(validateExpiry(draft({ appliesFrom: "2026-13-01" })).appliesFrom).toBe(
      "Pick a valid date, or leave it empty.",
    );
    expect(firstExpiryProblem({})).toBeNull();
  });
});

describe("what is sent", () => {
  it("sends every value, the deadline with it, empty 'applies from' as null", () => {
    expect(expiryInput(base())).toEqual({
      enabled: true,
      validity: "month",
      validityDays: 30,
      claimUntilDay: 8,
      carryForwardEnabled: false,
      carryFromDay: 29,
      carryUntilDay: 2,
      useDayInWindow: true,
      pendingStaysValid: true,
      types: { otAllowance: true, otShift: true, holidayWork: true, balance: true },
      appliesFrom: null,
    });
    expect(expiryInput(draft({ claimUntilDay: "0" })).claimUntilDay).toBe(0);
    expect(expiryInput(draft({ appliesFrom: "2026-11-01" })).appliesFrom).toBe("2026-11-01");
  });

  it("leaves out a greyed-out box that cannot be read, so the server keeps its value", () => {
    const sent = expiryInput(draft({ validityDays: "", carryUntilDay: "x" }));
    expect("validityDays" in sent).toBe(false);
    expect("carryUntilDay" in sent).toBe(false);
    expect(sent.carryFromDay).toBe(29);
  });
});

describe("the form values", () => {
  it("are null for a server that does not report the rule, and fill in what a partial reply leaves out", () => {
    expect(expiryDraftFrom(null)).toBeNull();
    expect(expiryDraftFrom(undefined)).toBeNull();
    expect(
      expiryDraftFrom({ enabled: false, validity: "days", validityDays: 10, types: { otAllowance: false } as never }),
    ).toEqual({
      ...base(),
      enabled: false,
      validity: "days",
      validityDays: "10",
      types: { otAllowance: false, otShift: true, holidayWork: true, balance: true },
    });
    // a server of 2026-12-01 (no deadline, carry-forward on) reads as it says
    expect(expiryDraftFrom({ ...EXPIRY_DEFAULTS, claimUntilDay: undefined, carryForwardEnabled: true })).toMatchObject({
      claimUntilDay: "8",
      carryForwardEnabled: true,
    });
  });

  it("are the same rule whatever the spelling of a number", () => {
    expect(sameExpiry(base(), draft({ claimUntilDay: "8.0" }))).toBe(true);
    expect(sameExpiry(base(), draft({ claimUntilDay: "5" }))).toBe(false);
    expect(sameExpiry(base(), draft({ carryFromDay: "29.0" }))).toBe(true);
    expect(sameExpiry(null, null)).toBe(true);
    expect(sameExpiry(base(), null)).toBe(false);
  });
});

describe("the confirm dialog", () => {
  it("lists every change, saved value to new value, in the tab's order", () => {
    const changes = expiryChanges(
      base(),
      draft({
        validity: "days",
        validityDays: "45",
        claimUntilDay: "0",
        pendingStaysValid: false,
        types: { otAllowance: true, otShift: false, holidayWork: true, balance: true },
        appliesFrom: "2026-11-01",
      }),
    );
    expect(changes.map((c) => `${c.label}: ${c.from} -> ${c.to}`)).toEqual([
      "Claim validity period: Within the month it was earned -> 45 days after it was earned",
      "Claim deadline: Day 8 of the next month -> End of the earned month",
      "Requests sent in time stay valid: On -> Off",
      "Applies to: All four kinds -> OT allowance (Type 1), Sunday / holiday work, Compensation balance",
      "Applies to compensation earned from: Everything -> 1 Nov 2026",
    ]);
    expect(changes.every((c) => !c.money)).toBe(true);
    expect(expiryChanges(base(), base())).toEqual([]);
    expect(expiryChanges(null, base())).toEqual([]);
  });

  it("puts the deadline, the validity and the kinds into words", () => {
    expect(claimDeadlineText({ claimUntilDay: "8" })).toBe("Day 8 of the next month");
    expect(claimDeadlineText({ claimUntilDay: "0" })).toBe("End of the earned month");
    expect(validityText({ validity: "days", validityDays: "1" })).toBe("1 day after it was earned");
    expect(typesText({ otAllowance: false, otShift: false, holidayWork: false, balance: false })).toBe("Nothing");
  });
});
