import { describe, expect, it } from "vitest";
import {
  COMP_DETAIL_TYPES,
  COMP_TYPE_LABELS,
  actionText,
  approvalExtras,
  compDetailOf,
  compSections,
  compSummaryText,
  dayHasContent,
  dayText,
  dayTone,
  earnedText,
  earnsText,
  hhmm,
  lateText,
  minutesText,
  momentText,
  parseCompDetail,
  punchOrigin,
  punchTitle,
  punchTypeText,
  requestedLine,
  roleText,
  shiftText,
  shiftsText,
  statusTone,
  statusWord,
  submittedByText,
  type CompDetail,
} from "./comp-detail";
import { BIRTHDAY_DETAIL, OT_SHIFT_DETAIL } from "./fixtures";
import { BACKEND_SAMPLES } from "./samples";

const parsed = (raw: unknown): CompDetail => {
  const d = parseCompDetail(raw);
  if (!d) throw new Error("expected a detail");
  return d;
};

describe("parseCompDetail: the block as the server sends it", () => {
  it("reads every part of a full block", () => {
    const d = parsed(OT_SHIFT_DETAIL);
    expect(d.type).toBe("ot_shift");
    expect(d.typeLabel).toBe("OT shift compensation (Type 2)");
    expect(d.earned).toEqual({ date: "2026-11-16", label: "OT on Mon 16 Nov 2026", sources: [] });
    expect(d.requested).toEqual({ date: "2026-12-03", label: "Thu 3 Dec 2026", portion: "full", shifts: 1 });
    expect(d.submittedAt).toBe("2026-11-25T10:00:08+05:30");
    expect(d.submittedBy).toEqual({ name: "Asha K", role: "employee" });
    expect(d.raisedByRole).toBe("employee");
    expect(d.reason).toBe("Stock count after the shift");
    expect(d.why).toContain("2 h 40 min past the shift end");
    expect(d.value).toEqual({ shifts: 0.5, minutes: null, text: "0.50 shift" });
    expect(d.status).toBe("pending");
    expect(d.statusLabel).toBe("Pending");
    expect(d.stage).toBe("Waiting for HR");
    expect(d.trail).toHaveLength(2);
    expect(d.trail[1]).toEqual({
      role: "hod",
      roleLabel: "Department Head",
      name: "Suresh Raj",
      action: "approved",
      at: "2026-11-26T10:30:00+05:30",
      comment: "Count was needed",
    });
    expect(d.remarks).toBe("Count was needed");
    expect(d.decidedAt).toBeNull();
    expect(d.expiresOn).toBe("2026-12-02");
  });

  it("reads the evidence: the earned day with its shift and every punch, the requested day still to come", () => {
    const { earnedDay, requestedDay } = parsed(OT_SHIFT_DETAIL).evidence;
    expect(earnedDay).toMatchObject({
      date: "2026-11-16",
      shift: { name: "General", start: "09:00", end: "19:00" },
      status: "present",
      statusLabel: "Present",
      firstPunch: "08:55",
      lastPunch: "21:40",
      extraMinutes: 160,
      note: null,
    });
    expect(earnedDay?.punches).toEqual([
      { time: "08:55", type: "in", source: "biometric:HO", sourceLabel: "Biometric device", counted: true },
      { time: "13:02", type: "out", source: "geo", sourceLabel: "Geo punch (mobile)", counted: true },
      { time: "21:40", type: "ot", source: "on_duty", sourceLabel: "OT Punch 1", counted: false },
    ]);
    expect(requestedDay).toMatchObject({
      date: "2026-12-03",
      shift: { name: "General", start: "09:00", end: "19:00" },
      status: "future",
      punches: [],
      isLate: null,
      earns: null,
      note: "Still to come",
    });
  });

  it("is null for nothing, for a non-object, and for a block that does not say what it is", () => {
    expect(parseCompDetail(undefined)).toBeNull();
    expect(parseCompDetail(null)).toBeNull();
    expect(parseCompDetail("ot_shift")).toBeNull();
    expect(parseCompDetail([OT_SHIFT_DETAIL])).toBeNull();
    expect(parseCompDetail({ status: "pending", reason: "x" })).toBeNull();
    expect(parseCompDetail({ type: "  ", typeLabel: "" })).toBeNull();
  });

  it("never invents: a bare block keeps every missing part null or empty", () => {
    const d = parsed({ type: "sunday_work" });
    expect(d.typeLabel).toBe("Sunday work");
    expect(d).toMatchObject({
      earned: null,
      requested: null,
      submittedAt: null,
      submittedBy: null,
      raisedByRole: null,
      reason: null,
      why: null,
      value: null,
      evidence: { earnedDay: null, requestedDay: null },
      status: null,
      statusLabel: null,
      stage: null,
      trail: [],
      decidedAt: null,
      remarks: null,
      expiresOn: null,
    });
  });

  it("takes a label alone, and a type it does not know with the server's label (or a plain word)", () => {
    expect(parsed({ typeLabel: "Shift compensation" })).toMatchObject({ type: "", typeLabel: "Shift compensation" });
    expect(parsed({ type: "night_bonus" }).typeLabel).toBe("Compensation");
    expect(parsed({ type: "NIGHT_BONUS", typeLabel: "Night bonus" })).toMatchObject({
      type: "night_bonus",
      typeLabel: "Night bonus",
    });
  });

  it("has a label for every kind the brief lists", () => {
    for (const type of COMP_DETAIL_TYPES) expect(parsed({ type }).typeLabel).toBe(COMP_TYPE_LABELS[type]);
  });

  it("reads snake_case keys, numbers sent as text, times with seconds and a datetime's day", () => {
    const d = parsed({
      type_label: "Holiday work",
      submitted_at: "2026-11-01T09:00:00+05:30",
      submitted_by: { name: " Meena ", role: "HR" },
      raised_by_role: "HR",
      value: { shifts: "0.75" },
      evidence: {
        earned_day: {
          date: "2026-10-31T00:00:00+05:30",
          shift: { name: "Night", start_time: "20:00:00", end_time: "8:00" },
          first_punch: "19:58:12",
          last_punch: "08:02",
          extra_minutes: "2",
          status_label: "Present",
          punches: [{ at: "19:58:12", direction: "IN", source_label: "Device" }, { time: "" }, "x", null],
        },
        requested_day: { date: "2026-11-02", is_late: true, late_minutes: "12", earns: 0.5 },
      },
      decided_at: "2026-11-02T10:00:00+05:30",
      expires_on: "2026-11-30",
      status_label: "Approved",
      status: "APPROVED",
    });
    expect(d.typeLabel).toBe("Holiday work");
    expect(d.submittedAt).toBe("2026-11-01T09:00:00+05:30");
    expect(d.submittedBy).toEqual({ name: "Meena", role: "hr" });
    expect(d.raisedByRole).toBe("hr");
    expect(d.value).toEqual({ shifts: 0.75, minutes: null, text: "0.75 shift" });
    expect(d.evidence.earnedDay).toMatchObject({
      date: "2026-10-31",
      shift: { name: "Night", start: "20:00", end: "08:00" },
      firstPunch: "19:58",
      lastPunch: "08:02",
      extraMinutes: 2,
      statusLabel: "Present",
      punches: [{ time: "19:58", type: "in", source: null, sourceLabel: "Device", counted: null }],
    });
    expect(d.evidence.requestedDay).toMatchObject({ isLate: true, lateMinutes: 12, earns: 0.5 });
    expect(d.decidedAt).toBe("2026-11-02T10:00:00+05:30");
    expect(d.expiresOn).toBe("2026-11-30");
    expect(d.status).toBe("approved");
    expect(d.statusLabel).toBe("Approved");
  });

  it("writes the value from the minutes when the server sends no text, and drops an empty value", () => {
    expect(parsed({ type: "ot_allowance", value: { minutes: 30 } }).value).toEqual({
      shifts: null,
      minutes: 30,
      text: "30 min",
    });
    expect(parsed({ type: "ot_allowance", value: { shifts: null, minutes: "", text: " " } }).value).toBeNull();
    expect(parsed({ type: "ot_allowance", value: "0.5" }).value).toBeNull();
  });

  it("words a status the server did not label, and keeps an unknown status as sent", () => {
    expect(parsed({ type: "ot_shift", status: "withdrawn" }).statusLabel).toBe("Withdrawn");
    expect(parsed({ type: "ot_shift", status: "on_hold" })).toMatchObject({
      status: "on_hold",
      statusLabel: "On hold",
    });
  });

  it("reads the credits a day off from the balance uses, and leaves out an empty one", () => {
    const d = parsed({
      type: "use_balance",
      earned: {
        label: "From the balance (earned on 22 Nov, 29 Nov)",
        sources: [
          { date: "2026-11-22", label: "Sunday worked on Sun 22 Nov 2026", shifts: 0.5 },
          { date: "2026-11-29", shifts: "0.25" },
          {},
          "x",
        ],
      },
    });
    expect(d.earned).toEqual({
      date: null,
      label: "From the balance (earned on 22 Nov, 29 Nov)",
      sources: [
        { date: "2026-11-22", label: "Sunday worked on Sun 22 Nov 2026", shifts: 0.5 },
        { date: "2026-11-29", label: null, shifts: 0.25 },
      ],
    });
    expect(parsed({ type: "use_balance", earned: { sources: [] } }).earned).toBeNull();
  });

  it("keeps a requested date with its part of the day; an unknown part is no part, an empty date is no date", () => {
    expect(
      parsed({ type: "birthday_compensation", requested: { date: "2026-11-20", portion: "SECOND_HALF" } }).requested,
    ).toEqual({ date: "2026-11-20", label: null, portion: "second_half", shifts: null });
    expect(
      parsed({ type: "birthday_compensation", requested: { date: "2026-11-20", portion: "morning" } }).requested
        ?.portion,
    ).toBeNull();
    expect(parsed({ type: "birthday_compensation", requested: { portion: "full" } }).requested).toBeNull();
    expect(parsed({ type: "birthday_compensation", requested: { date: "soon" } }).requested).toBeNull();
  });

  it("takes who sent it as a name alone, and drops an empty one", () => {
    expect(parsed({ type: "ot_shift", submittedBy: "Admin" }).submittedBy).toEqual({ name: "Admin", role: null });
    expect(parsed({ type: "ot_shift", submittedBy: "" }).submittedBy).toBeNull();
    expect(parsed({ type: "ot_shift", submittedBy: {} }).submittedBy).toBeNull();
  });

  it("drops a day that says nothing, and reads a shift sent as its name", () => {
    expect(parsed({ type: "ot_shift", evidence: { earnedDay: { punches: [] } } }).evidence.earnedDay).toBeNull();
    expect(parsed({ type: "ot_shift", evidence: { earnedDay: { shift: {} } } }).evidence.earnedDay).toBeNull();
    expect(
      parsed({ type: "ot_shift", evidence: { earnedDay: { shift: "General" } } }).evidence.earnedDay?.shift,
    ).toEqual({ name: "General", start: null, end: null });
    expect(parsed({ type: "ot_shift", evidence: { earnedDay: { shift: " " } } }).evidence.earnedDay).toBeNull();
    expect(parsed({ type: "ot_shift", evidence: "x" }).evidence).toEqual({ earnedDay: null, requestedDay: null });
  });

  it("reads what the requested day earns as a number, words or yes / no", () => {
    const earns = (value: unknown) =>
      parsed({ type: "use_balance", evidence: { requestedDay: { date: "2026-12-03", earns: value } } }).evidence
        .requestedDay?.earns;
    expect(earns(0.5)).toBe(0.5);
    expect(earns("Half a shift")).toBe("Half a shift");
    expect(earns(false)).toBe(false);
    expect(earns(Number.NaN)).toBeNull();
    expect(earns({})).toBeNull();
  });

  it("keeps a trail entry that says something, with the decider's comment under any key", () => {
    const d = parsed({
      type: "ot_shift",
      trail: [
        { role: "HOD", by: "Suresh", state: "Approved", remarks: "ok" },
        { role: "hr" },
        null,
        { comment: "Checked the punches" },
      ],
    });
    expect(d.trail).toEqual([
      { role: "hod", roleLabel: null, name: "Suresh", action: "approved", at: null, comment: "ok" },
      { role: null, roleLabel: null, name: null, action: null, at: null, comment: "Checked the punches" },
    ]);
  });
});

describe("compDetailOf: wherever the row keeps it", () => {
  it("finds it on the row, in the Requests hub's extra, in an OT row's claim, or spelled snake_case", () => {
    expect(compDetailOf({ id: 1, compDetail: OT_SHIFT_DETAIL })?.type).toBe("ot_shift");
    expect(compDetailOf({ id: 1, comp_detail: OT_SHIFT_DETAIL })?.type).toBe("ot_shift");
    expect(compDetailOf({ id: 1, extra: { compDetail: BIRTHDAY_DETAIL } })?.type).toBe("birthday_compensation");
    expect(compDetailOf({ id: 1, claim: { compDetail: OT_SHIFT_DETAIL } })?.type).toBe("ot_shift");
  });

  it("is null for a row without one (an older server) or with one that says nothing", () => {
    expect(compDetailOf(null)).toBeNull();
    expect(compDetailOf("row")).toBeNull();
    expect(compDetailOf({ id: 1, extra: {} })).toBeNull();
    expect(compDetailOf({ id: 1, compDetail: { reason: "x" }, extra: { compDetail: null } })).toBeNull();
  });
});

describe("words and dates", () => {
  it("writes a day with its weekday, never shifted by the zone, and keeps text it cannot read", () => {
    expect(dayText("2026-11-16")).toBe("Mon 16 Nov 2026");
    expect(dayText("2026-12-03T23:30:00Z")).toBe("Thu 3 Dec 2026");
    expect(dayText("2026-02-30")).toBe("2026-02-30");
    expect(dayText("soon")).toBe("soon");
    expect(dayText(null)).toBe("");
  });

  it("writes a moment in India's time, with or without the seconds", () => {
    expect(momentText("2026-11-25T10:00:08+05:30")).toBe("25 Nov 2026, 10:00:08 am");
    expect(momentText("2026-11-25T04:30:08Z")).toBe("25 Nov 2026, 10:00:08 am");
    expect(momentText("2026-11-25T18:45:00Z", { seconds: false })).toBe("26 Nov 2026, 12:15 am");
    expect(momentText("2026-11-25T07:00:00Z", { seconds: false })).toBe("25 Nov 2026, 12:30 pm");
    expect(momentText("not a time")).toBe("not a time");
    expect(momentText(undefined)).toBe("");
  });

  it("writes shifts, minutes and clock times", () => {
    expect(shiftsText(0.5)).toBe("0.50 shift");
    expect(minutesText(40)).toBe("40 min");
    expect(minutesText(120)).toBe("2 h");
    expect(minutesText(160)).toBe("2 h 40 min");
    expect(minutesText(-5)).toBe("0 min");
    expect(hhmm("9:02")).toBe("09:02");
    expect(hhmm("21:40:59.5")).toBe("21:40");
    expect(hhmm("21:40 (next day)")).toBe("21:40 (next day)");
    expect(hhmm(940)).toBeNull();
  });

  it("names statuses, roles, actions and punch types, the server's own label first", () => {
    expect(statusWord("approved")).toBe("Approved");
    expect(statusWord("pending_hr")).toBe("Pending hr");
    expect(roleText("hod")).toBe("Department Head");
    expect(roleText("hod", "HOD")).toBe("HOD");
    expect(roleText("auditor")).toBe("Auditor");
    expect(roleText(null)).toBe("");
    expect(actionText("assigned")).toBe("Assigned");
    expect(actionText("escalated")).toBe("Escalated");
    expect(actionText(null)).toBe("");
    expect(punchTypeText("in")).toBe("In");
    expect(punchTypeText("out")).toBe("Out");
    expect(punchTypeText("ot")).toBe("OT");
    expect(punchTypeText("break")).toBe("Break");
  });

  it("colours a status and a day's verdict in the drawers' tones", () => {
    expect(["pending", "approved", "rejected", "expired", "withdrawn", null].map(statusTone)).toEqual([
      "indigo",
      "teal",
      "rose",
      "amber",
      "slate",
      "slate",
    ]);
    expect(["present", "absent", "half_shift", "late", "future", "holiday", null].map(dayTone)).toEqual([
      "teal",
      "rose",
      "amber",
      "amber",
      "indigo",
      "slate",
      "slate",
    ]);
  });

  it("knows where a punch came from, and says a punch in words", () => {
    expect(
      [null, "biometric:adms", "device", "geo", "mobile_app", "on_duty", "missing_punch", "hr_entry"].map(punchOrigin),
    ).toEqual(["device", "device", "device", "geo", "geo", "on_duty", "missing_punch", "other"]);
    expect(punchTitle({ time: "21:40", type: "ot", source: "on_duty", sourceLabel: "On-Duty", counted: true })).toBe(
      "OT 21:40, On-Duty",
    );
    expect(
      punchTitle({ time: "21:40", type: "ot", source: "on_duty", sourceLabel: "OT Punch 1", counted: false }),
    ).toBe("OT 21:40, OT Punch 1 (not counted on this day)");
    expect(punchTitle({ time: "08:55", type: "", source: null, sourceLabel: null, counted: null })).toBe("08:55");
  });

  it("writes a shift, what a day earns, the earned and requested lines, and who sent it", () => {
    expect(shiftText({ name: "General", start: "09:00", end: "19:00" })).toBe("General · 09:00 – 19:00");
    expect(shiftText({ name: null, start: "09:00", end: null })).toBe("09:00");
    expect(shiftText(null)).toBe("");
    expect([0.5, "Half a shift", true, false, null].map(earnsText)).toEqual([
      "0.50 shift",
      "Half a shift",
      "Yes",
      "No",
      "",
    ]);

    const ot = parsed(OT_SHIFT_DETAIL);
    expect(earnedText(ot)).toBe("OT on Mon 16 Nov 2026");
    expect(earnedText(parsed({ type: "sunday_work", earned: { date: "2026-11-22" } }))).toBe("Sun 22 Nov 2026");
    expect(requestedLine(ot)).toBe("Thu 3 Dec 2026 · Full day");
    expect(requestedLine(parsed({ type: "use_balance", requested: { date: "2026-12-03" } }))).toBe("Thu 3 Dec 2026");
    expect(requestedLine(parsed({ type: "use_balance" }))).toBe("");
    expect(submittedByText(ot)).toBe("Asha K (Employee)");
    expect(submittedByText(parsed({ type: "x", submittedBy: { name: "Asha" } }))).toBe("Asha");
    expect(submittedByText(parsed({ type: "x", raisedByRole: "hr" }))).toBe("HR");
    expect(submittedByText(parsed({ type: "x" }))).toBe("");
    expect(compSummaryText(ot)).toBe("OT on Mon 16 Nov 2026 · 0.50 shift");
  });
});

describe("which parts the panel draws", () => {
  it("draws every part of a full request, in the brief's order", () => {
    expect(compSections(parsed(OT_SHIFT_DETAIL))).toEqual([
      "header",
      "earned",
      "requested",
      "submitted",
      "reason",
      "attendance",
      "approval",
    ]);
  });

  it("leaves out a part with nothing to say (no reason, no attendance)", () => {
    expect(compSections(parsed(BIRTHDAY_DETAIL))).toEqual(["header", "earned", "requested", "submitted", "approval"]);
    expect(compSections(parsed({ type: "ot_shift" }))).toEqual(["header"]);
    expect(compSections(parsed({ type: "ot_shift", why: "Worked past the end" }))).toEqual(["header", "earned"]);
    expect(compSections(parsed({ type: "ot_shift", stage: "Waiting for HR" }))).toEqual(["header", "approval"]);
  });

  it("keeps only what the request is in a compact panel", () => {
    expect(compSections(parsed(OT_SHIFT_DETAIL), { compact: true })).toEqual([
      "header",
      "earned",
      "requested",
      "reason",
    ]);
  });

  it("shows the remark and the decision time only when the trail does not already say them", () => {
    const birthday = parsed(BIRTHDAY_DETAIL);
    expect(approvalExtras(birthday)).toEqual({ remarks: null, decidedAt: null });
    expect(approvalExtras({ trail: [], remarks: "Not this month", decidedAt: "2026-11-19T11:00:00+05:30" })).toEqual({
      remarks: "Not this month",
      decidedAt: "2026-11-19T11:00:00+05:30",
    });
    expect(compSections(parsed({ type: "x", remarks: "Not this month" }))).toEqual(["header", "approval"]);
  });

  it("knows an empty day from one that says something", () => {
    expect(dayHasContent(null)).toBe(false);
    expect(dayHasContent(parsed(OT_SHIFT_DETAIL).evidence.earnedDay)).toBe(true);
  });
});

describe("the backend's own blocks (api/compensation_detail.py, every kind)", () => {
  const sample = (key: keyof typeof BACKEND_SAMPLES) => parsed(BACKEND_SAMPLES[key]);

  it("reads every kind, with the kind's own label", () => {
    for (const key of Object.keys(BACKEND_SAMPLES) as (keyof typeof BACKEND_SAMPLES)[]) {
      const d = sample(key);
      expect(d.type).toBe(key);
      expect(d.typeLabel).toBe(COMP_TYPE_LABELS[key]);
      expect(d.why).toBeTruthy();
      expect(d.value?.text).toBeTruthy();
      expect(d.trail[0].action).toBe("submitted");
    }
  });

  it("an OT allowance placed on a date: minutes, the day asked for, the shift of both days", () => {
    const d = sample("ot_allowance");
    expect(d.value).toEqual({ shifts: null, minutes: 30, text: "30 min late-in allowance" });
    expect(requestedLine(d)).toBe("Wed 2 Dec 2026");
    expect(d.requested).toEqual({ date: "2026-12-02", label: "Wed 2 Dec 2026", portion: null, shifts: null });
    expect(d.evidence.requestedDay?.shift).toEqual({ name: "Regular shift mens", start: "09:00", end: "19:00" });
    expect(d.evidence.earnedDay?.punches.every((p) => p.counted === true)).toBe(true);
    expect(d.evidence.earnedDay?.punches[0].source).toBe("biometric:HO");
    expect(punchOrigin(d.evidence.earnedDay?.punches[0].source)).toBe("device");
    expect(compSummaryText(d)).toBe("OT on Thu 5 Nov 2026 · 30 min late-in allowance");
  });

  it("a day off from the balance: the credits it uses and how much of the day", () => {
    const d = sample("use_balance");
    expect(d.earned?.sources).toEqual([{ date: "2026-11-15", label: "Sunday worked on Sun 15 Nov 2026", shifts: 0.5 }]);
    expect(requestedLine(d)).toBe("Fri 4 Dec 2026 · 0.50 shift");
  });

  it("Birthday Compensation: its part of the day and its value in days; an absent day asked for is not 'on time'", () => {
    const d = sample("birthday_compensation");
    expect(requestedLine(d)).toBe("Tue 3 Nov 2026 · Full day");
    expect(d.value?.text).toBe("1.00 day");
    const day = d.evidence.requestedDay!;
    expect(day).toMatchObject({ status: "absent", isLate: false, lateMinutes: null, earns: 0 });
    expect(lateText(day)).toBe("");
    expect(earnsText(day.earns)).toBe("0.00 shift");
  });

  it("a Sunday or holiday worked asks for no date", () => {
    expect(sample("sunday_work").requested).toBeNull();
    expect(compSections(sample("sunday_work"))).not.toContain("requested");
    expect(compSections(sample("holiday_work"))).toContain("attendance");
  });

  it("a rejected one: 'Not approved', the reason in the trail and not said twice", () => {
    const d = sample("birthday_credit");
    expect(d.status).toBe("rejected");
    expect(d.statusLabel).toBe("Not approved");
    expect(statusTone(d.status)).toBe("rose");
    expect(d.trail.map((t) => [t.role, t.action])).toEqual([
      ["employee", "submitted"],
      ["hod", "rejected"],
    ]);
    expect(approvalExtras(d).remarks).toBeNull();
  });

  it("an OT shift claim at HR's step after the Department Head", () => {
    const d = sample("ot_shift");
    expect(d.statusLabel).toBe("Approved by the Department Head, waiting for HR");
    expect(d.stage).toBe("Waiting for HR");
    expect(requestedLine(d)).toBe("Thu 3 Dec 2026 · 0.50 shift");
  });

  it("keeps the old view for a block that failed to build (null), and reads a decision stamped before trails", () => {
    expect(compDetailOf({ id: 1, compDetail: null })).toBeNull();
    const old = parsed({
      type: "holiday_work",
      stage: "Waiting for the Department Head or HR",
      trail: [{ role: null, name: "Meena", action: "approved", at: "2026-10-01T10:00:00+05:30", comment: null }],
    });
    expect(old.stage).toBe("Waiting for the Department Head or HR");
    expect(old.trail[0]).toMatchObject({ role: null, name: "Meena", action: "approved" });
    expect(roleText(old.trail[0].role, old.trail[0].roleLabel)).toBe("");
  });

  it("says late only when the day has a punch", () => {
    expect(lateText({ isLate: true, lateMinutes: 12, firstPunch: "09:27" })).toBe("Late by 12 min");
    expect(lateText({ isLate: true, lateMinutes: null, firstPunch: "09:27" })).toBe("Late");
    expect(lateText({ isLate: false, lateMinutes: 0, firstPunch: "08:58" })).toBe("On time");
    expect(lateText({ isLate: false, lateMinutes: null, firstPunch: "08:58" })).toBe("On time");
    expect(lateText({ isLate: false, lateMinutes: null, firstPunch: null })).toBe("");
    expect(lateText({ isLate: null, lateMinutes: null, firstPunch: null })).toBe("");
  });
});
