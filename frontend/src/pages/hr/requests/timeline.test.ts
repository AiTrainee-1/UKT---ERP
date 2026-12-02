// Where every request stands (owner brief 2026-12-02): the server's additive `contact` / `timeline` blocks read loosely,
// the same shape built from `approval` / `decided` for an older server, and the one status line the list shows.

import { describe, expect, it } from "vitest";
import type { ApprovalProgress } from "@/lib/approval-workflow";
import type { HubItem } from "./logic";
import {
  contactOf,
  deriveTimeline,
  durationText,
  parseTimeline,
  shortDuration,
  statusLine,
  statusLineText,
  timelineOf,
  waitingLabel,
  whenShort,
} from "./timeline";

const NOW = new Date("2026-12-02T12:00:00+05:30");
const H = 3600;
const D = 86_400;

const progress = (over: Partial<ApprovalProgress> = {}): ApprovalProgress => ({
  workflow: "leave",
  label: "Leave",
  enabled: true,
  steps: [
    { index: 0, roles: ["hod"], mandatory: true, state: "pending", label: "HOD" },
    { index: 1, roles: ["hr"], mandatory: true, state: "waiting", label: "HR" },
  ],
  currentStep: 0,
  waitingFor: ["hod"],
  canAct: { hod: true, hr: false },
  ...over,
});

const item = (over: Partial<HubItem> = {}): HubItem => ({
  key: "leave-1",
  kind: "leave",
  id: 1,
  employee: {
    id: 1,
    code: "E001",
    name: "Asha Kumar",
    department: "Cutting",
    departmentId: 5,
    designation: "Operator",
    branch: "Unit1",
    branchId: 10,
    type: "staff",
    photoUrl: null,
  },
  label: "Sick Leave",
  summary: "",
  reason: null,
  date: null,
  details: [],
  status: "pending",
  rawStatus: "pending",
  statusLabel: null,
  queue: "hod",
  approval: progress(),
  submittedAt: "2026-11-28T09:00:00+05:30",
  decided: null,
  extra: {},
  ...over,
});

const CONTACT = {
  employeePhone: "98765 43210",
  hod: { id: 7, name: "Suresh R", phone: "+91 90000 11111", designation: "Production Manager" },
};

describe("words for a wait", () => {
  it("says a wait to the minute, and in one unit for a list row", () => {
    expect(durationText(30)).toBe("under a minute");
    expect(durationText(25 * 60)).toBe("25 min");
    expect(durationText(5 * H)).toBe("5 h");
    expect(durationText(5 * H + 20 * 60)).toBe("5 h 20 min");
    expect(durationText(D + 3 * H)).toBe("1 day 3 h");
    expect(durationText(3 * D)).toBe("3 days");
    expect(durationText(null)).toBeNull();
    expect(durationText(-5)).toBeNull();
    expect(shortDuration(20)).toBe("< 1 min");
    expect(shortDuration(25 * 60)).toBe("25 min");
    expect(shortDuration(5 * H + 50 * 60)).toBe("5 h");
    expect(shortDuration(3 * D + 23 * H)).toBe("3 days");
    expect(shortDuration(D)).toBe("1 day");
  });

  it("names the step a request waits at", () => {
    expect(waitingLabel({ key: "hod", label: "HOD" })).toBe("Waiting for the Department Head");
    expect(waitingLabel({ key: "hr", label: "HR" })).toBe("Waiting for HR");
    expect(waitingLabel({ key: "hod_or_hr", label: "Department Head or HR" })).toBe(
      "Waiting for the Department Head or HR",
    );
  });

  it("writes a moment short, with the year only when it is not this year's", () => {
    expect(whenShort("2026-12-02T10:05:00+05:30", NOW)).toMatch(/^\d{1,2} \w{3} \d{1,2}:\d{2}\s?[ap]m$/i);
    expect(whenShort("2025-12-02T10:05:00+05:30", NOW)).toContain("2025");
    expect(whenShort(null, NOW)).toBe("");
  });
});

describe("contact", () => {
  it("reads the employee's phone and the Department Head", () => {
    expect(
      contactOf(item({ contact: { ...CONTACT, hod: { ...CONTACT.hod, code: "M007", managerId: 3 }, hodNote: null } })),
    ).toEqual({
      employeePhone: "98765 43210",
      hod: {
        id: 7,
        code: "M007",
        managerId: 3,
        name: "Suresh R",
        phone: "+91 90000 11111",
        designation: "Production Manager",
      },
      hodNote: null,
    });
  });

  it("says why there is no Department Head", () => {
    const note = "No Department Head is assigned to this employee.";
    expect(contactOf(item({ contact: { employeePhone: "9", hod: null, hodNote: note } }))).toEqual({
      employeePhone: "9",
      hod: null,
      hodNote: note,
    });
  });

  it("is null from an older server, and tolerant of a part missing", () => {
    expect(contactOf(item())).toBeNull();
    expect(contactOf(item({ contact: "nope" }))).toBeNull();
    expect(contactOf(item({ contact: null }))).toBeNull();
    expect(contactOf(item({ contact: { employeePhone: "", hod: { phone: "1" } } }))).toEqual({
      employeePhone: null,
      hod: null,
      hodNote: null,
    });
  });
});

describe("the server's timeline", () => {
  const server = {
    status: "pending",
    statusLabel: "Waiting for HR",
    submitted: { at: "2026-11-28T09:00:00+05:30", by: { name: "Asha Kumar", role: "employee" } },
    steps: [
      {
        key: "hod",
        label: "Department Head",
        state: "approved",
        actor: { name: "Suresh R", role: "hod" },
        expected: null,
        at: "2026-11-29T10:00:00+05:30",
        waitedSeconds: D + H,
        waitedText: "1 day 1 h",
        comment: "Fine by me",
      },
      {
        key: "hr",
        label: "HR",
        state: "pending",
        actor: null,
        expected: { name: "HR", phone: null },
        at: null,
        waitedSeconds: null,
        waitedText: null,
        comment: null,
      },
      { key: "md", label: "Managing Director", state: "not_required" },
    ],
    current: {
      stepKey: "hr",
      label: "Waiting for HR",
      expected: { name: "HR", phone: null },
      since: "2026-11-29T10:00:00+05:30",
      pendingSeconds: 3 * D + 2 * H,
      pendingText: "3 days 2 h",
      pendingDays: 3,
    },
    totalSeconds: null,
    totalText: null,
    remarks: "Fine by me",
  };

  it("is read as sent, and preferred over the item's own keys", () => {
    const t = timelineOf(item({ timeline: server }), NOW);
    expect(t.source).toBe("server");
    expect(t.status).toBe("pending");
    expect(t.steps.map((s) => [s.key, s.state])).toEqual([
      ["hod", "approved"],
      ["hr", "pending"],
      ["md", "not_required"],
    ]);
    expect(t.steps[0].actor).toEqual({ name: "Suresh R", role: "hod" });
    expect(t.current?.pendingText).toBe("3 days 2 h");
    expect(t.remarks).toBe("Fine by me");
  });

  it("fills only what can be worked out: texts from seconds, the wait from `since`, the step's own label", () => {
    const t = parseTimeline(
      {
        status: "pending",
        steps: [{ key: "hr", state: "pending", waitedSeconds: 5 * H }, { key: "x", state: "odd" }, "junk"],
        current: { since: "2026-12-02T07:00:00+05:30" },
      },
      "2026-12-01T09:00:00+05:30",
      NOW,
    )!;
    expect(t.steps.map((s) => [s.key, s.label, s.state, s.waitedText])).toEqual([
      ["hr", "HR", "pending", "5 h"],
      ["x", "X", "waiting", null],
    ]);
    expect(t.submitted.at).toBe("2026-12-01T09:00:00+05:30");
    expect(t.current).toMatchObject({ stepKey: "hr", label: "Waiting for HR", pendingSeconds: 5 * H, pendingDays: 0 });
    expect(t.statusLabel).toBe("Waiting for HR");
  });

  it("is not a timeline without its steps or a known status: the item's own keys are used instead", () => {
    expect(parseTimeline(null, null, NOW)).toBeNull();
    expect(parseTimeline({ status: "pending" }, null, NOW)).toBeNull();
    expect(parseTimeline({ status: "maybe", steps: [] }, null, NOW)).toBeNull();
    expect(timelineOf(item({ timeline: { status: "maybe", steps: [] } }), NOW).source).toBe("derived");
  });
});

describe("built from the item (an older server)", () => {
  it("waits at the Department Head, named from the contact, since it was sent", () => {
    const t = deriveTimeline(item({ contact: CONTACT }), contactOf(item({ contact: CONTACT })), NOW);
    expect(t.source).toBe("derived");
    expect(t.submitted.by).toEqual({ name: "Asha Kumar", role: "employee", via: null });
    expect(t.steps.map((s) => [s.key, s.label, s.state])).toEqual([
      ["hod", "Department Head", "pending"],
      ["hr", "HR", "waiting"],
    ]);
    expect(t.current).toMatchObject({
      stepKey: "hod",
      label: "Waiting for the Department Head",
      expected: { name: "Suresh R", phone: "+91 90000 11111", role: "hod" },
      since: "2026-11-28T09:00:00+05:30",
      pendingSeconds: 4 * D + 3 * H,
      pendingText: "4 days 3 h",
      pendingDays: 4,
    });
    expect(t.steps[1].expected).toEqual({ name: "HR", phone: null, role: "hr" });
    expect(t.totalSeconds).toBeNull();
  });

  it("counts each step's delay from the event before it", () => {
    const t = deriveTimeline(
      item({
        queue: "hr",
        approval: progress({
          steps: [
            {
              index: 0,
              roles: ["hod"],
              mandatory: true,
              state: "approved",
              by: "Suresh R",
              at: "2026-11-29T10:00:00+05:30",
              decidedBy: "hod",
              comment: "ok",
            },
            { index: 1, roles: ["hr"], mandatory: true, state: "pending" },
          ],
          currentStep: 1,
          waitingFor: ["hr"],
        }),
      }),
      null,
      NOW,
    );
    expect(t.steps[0]).toMatchObject({ actor: { name: "Suresh R", role: "hod" }, waitedText: "1 day 1 h" });
    expect(t.current).toMatchObject({ label: "Waiting for HR", since: "2026-11-29T10:00:00+05:30", pendingDays: 3 });
    expect(t.remarks).toBe("ok");
  });

  it("never invents a time: after a step with no time the next delay is unknown", () => {
    const t = deriveTimeline(
      item({
        approval: progress({
          steps: [
            { index: 0, roles: ["hod"], mandatory: true, state: "approved", by: "Suresh R" },
            { index: 1, roles: ["hr"], mandatory: true, state: "pending" },
          ],
          currentStep: 1,
          waitingFor: ["hr"],
        }),
      }),
      null,
      NOW,
    );
    expect(t.steps[0].at).toBeNull();
    expect(t.steps[0].waitedSeconds).toBeNull();
    expect(t.current).toMatchObject({ since: null, pendingSeconds: null, pendingText: null });
  });

  it("an approval HR gave alone (no pipeline sent) takes its decider, time and remark from `decided`", () => {
    const t = deriveTimeline(
      item({
        status: "approved",
        rawStatus: "approved",
        queue: null,
        approval: null,
        decided: { by: "Meena", role: "hr", at: "2026-11-28T14:30:00+05:30", comment: "Get well" },
      }),
      null,
      NOW,
    );
    expect(t.status).toBe("approved");
    expect(t.statusLabel).toBe("Approved");
    expect(t.steps).toEqual([
      expect.objectContaining({
        key: "hr",
        state: "approved",
        actor: { name: "Meena", role: "hr" },
        at: "2026-11-28T14:30:00+05:30",
        comment: "Get well",
        waitedText: "5 h 30 min",
      }),
    ]);
    expect(t.current).toBeNull();
    expect(t.totalText).toBe("5 h 30 min");
    expect(t.remarks).toBe("Get well");
  });

  it("a step the pipeline skipped stays skipped; a step after a rejection was never reached", () => {
    const skipped = deriveTimeline(
      item({
        status: "approved",
        rawStatus: "approved",
        approval: progress({
          steps: [
            { index: 0, roles: ["hod"], mandatory: false, state: "skipped" },
            { index: 1, roles: ["hr"], mandatory: true, state: "approved", by: "Meena", decidedBy: "hr" },
          ],
          currentStep: null,
          waitingFor: [],
        }),
        decided: { by: "Meena", role: "hr", at: "2026-11-28T10:00:00+05:30", comment: null },
      }),
      null,
      NOW,
    );
    expect(skipped.steps.map((s) => s.state)).toEqual(["skipped", "approved"]);
    expect(skipped.steps[1].at).toBe("2026-11-28T10:00:00+05:30");

    const rejected = deriveTimeline(
      item({
        status: "rejected",
        rawStatus: "rejected",
        approval: progress({
          steps: [
            { index: 0, roles: ["hod"], mandatory: true, state: "rejected", by: "Suresh R", comment: "Busy week" },
            { index: 1, roles: ["hr"], mandatory: true, state: "waiting" },
          ],
          currentStep: null,
          waitingFor: [],
        }),
        decided: { by: "Suresh R", role: "hod", at: "2026-11-28T11:00:00+05:30", comment: "Busy week" },
      }),
      null,
      NOW,
    );
    expect(rejected.steps.map((s) => s.state)).toEqual(["rejected", "waiting"]);
    expect(rejected.steps[1].expected).toBeNull();
    expect(rejected.totalText).toBe("2 h");
  });

  it("knows a withdrawn request, and who raised one for the employee", () => {
    expect(deriveTimeline(item({ status: "rejected", rawStatus: "withdrawn" }), null, NOW).status).toBe("withdrawn");
    const raised = deriveTimeline(
      item({ extra: { raisedByRole: "hr" }, details: [{ label: "Raised by", value: "Meena" }] }),
      null,
      NOW,
    );
    expect(raised.submitted.by).toEqual({ name: "Meena", role: "hr", via: null });
  });

  it("without a pipeline, a waiting request waits for its queue", () => {
    const t = deriveTimeline(item({ approval: null, queue: "hr" }), null, NOW);
    expect(t.steps).toEqual([expect.objectContaining({ key: "hr", state: "pending" })]);
    expect(t.current?.label).toBe("Waiting for HR");
  });
});

describe("the list's status line", () => {
  const line = (over: Partial<HubItem>) => statusLine(timelineOf(item(over), NOW), NOW);

  it("waiting: the stage, the person, how long; the wait amber from 3 days on", () => {
    const l = line({ contact: CONTACT });
    expect(l.lead).toBe("Waiting for the Department Head Suresh R");
    expect(l.parts).toEqual([{ text: "4 days", warn: true }]);
    expect(l.tone).toBe("overdue");
    expect(statusLineText(l)).toBe("Waiting for the Department Head Suresh R · 4 days");

    const fresh = line({ submittedAt: "2026-12-02T07:00:00+05:30", queue: "hr", approval: null });
    expect(statusLineText(fresh)).toBe("Waiting for HR · 5 h");
    expect(fresh.tone).toBe("waiting");
  });

  it("a recent step on an old request also says how long in all, and what is done so far", () => {
    const l = line({
      approval: progress({
        steps: [
          {
            index: 0,
            roles: ["hod"],
            mandatory: true,
            state: "approved",
            by: "Suresh R",
            at: "2026-12-02T08:00:00+05:30",
          },
          { index: 1, roles: ["hr"], mandatory: true, state: "pending" },
        ],
        currentStep: 1,
        waitingFor: ["hr"],
      }),
    });
    expect(l.lead).toBe("Waiting for HR");
    expect(l.parts).toEqual([
      { text: "4 h", warn: true },
      { text: "4 days in all", warn: true },
    ]);
    expect(l.progress).toBe(`HOD approved ${whenShort("2026-12-02T08:00:00+05:30", NOW)}`);
  });

  it("approved: each step's time, a skipped HOD said as such", () => {
    const l = line({
      status: "approved",
      rawStatus: "approved",
      approval: progress({
        steps: [
          {
            index: 0,
            roles: ["hod"],
            mandatory: true,
            state: "approved",
            by: "Suresh R",
            at: "2026-12-02T10:05:00+05:30",
          },
          { index: 1, roles: ["hr"], mandatory: true, state: "approved", by: "Meena", at: "2026-12-02T11:24:00+05:30" },
        ],
        currentStep: null,
        waitingFor: [],
      }),
    });
    expect(l.tone).toBe("approved");
    expect(statusLineText(l)).toBe(
      `Approved · HOD ${whenShort("2026-12-02T10:05:00+05:30", NOW)} · HR ${whenShort("2026-12-02T11:24:00+05:30", NOW)}`,
    );

    const skipped = line({
      status: "approved",
      rawStatus: "approved",
      approval: progress({
        steps: [
          { index: 0, roles: ["hod"], mandatory: false, state: "skipped" },
          { index: 1, roles: ["hr"], mandatory: true, state: "approved", by: "Meena" },
        ],
        currentStep: null,
        waitingFor: [],
      }),
    });
    expect(statusLineText(skipped)).toBe("Approved · HOD skipped · HR");
  });

  it("rejected: by whom, when, and the remark", () => {
    const l = line({
      status: "rejected",
      rawStatus: "rejected",
      approval: null,
      decided: { by: "Meena", role: "hr", at: "2026-12-02T11:24:00+05:30", comment: "Dates already taken" },
    });
    expect(l.tone).toBe("rejected");
    expect(l.lead).toBe("Rejected by HR");
    expect(l.parts).toEqual([{ text: whenShort("2026-12-02T11:24:00+05:30", NOW) }]);
    expect(l.remark).toBe("Dates already taken");
  });

  it("is the same line whichever kind it is, from the server's timeline when sent", () => {
    const fromServer = line({
      kind: "advance",
      submittedAt: "2026-12-02T09:00:00+05:30",
      timeline: {
        status: "pending",
        steps: [{ key: "hr", label: "HR", state: "pending" }],
        current: { stepKey: "hr", label: "Waiting for HR", pendingSeconds: 2 * H, since: "2026-12-02T10:00:00+05:30" },
      },
    });
    expect(statusLineText(fromServer)).toBe("Waiting for HR · 2 h");
  });
});

// shaped like the dev server's answers (backend/api/request_timeline.py, 2026-12-02)
describe("the server's real shapes", () => {
  const step = (over: Record<string, unknown>) => ({
    roles: [],
    mandatory: true,
    actor: null,
    expected: null,
    at: null,
    waitedSeconds: null,
    waitedText: null,
    comment: null,
    ...over,
  });
  const at = (over: Partial<HubItem>) => timelineOf(item(over), NOW);

  it("a shared 'Department Head or HR' step names both, never as a skipped HOD", () => {
    const t = at({
      timeline: {
        status: "pending",
        statusLabel: "Waiting for the Department Head or HR",
        submitted: { at: "2026-12-01T12:00:00+05:30", by: { name: "Asha Kumar", role: "employee" } },
        steps: [
          step({
            key: "hod_or_hr",
            label: "Department Head or HR",
            roles: ["hod", "hr"],
            state: "pending",
            expected: { name: "Bala Boss or HR", phone: "90000 22222", role: "hod_or_hr" },
          }),
        ],
        current: {
          stepKey: "hod_or_hr",
          label: "Waiting for the Department Head or HR",
          expected: { name: "Bala Boss or HR", phone: "90000 22222", role: "hod_or_hr" },
          since: "2026-12-01T12:00:00+05:30",
          pendingSeconds: D,
          pendingText: "1 day",
          pendingDays: 1,
          openSeconds: D,
          openText: "1 day",
          openDays: 1,
        },
      },
    });
    expect(t.steps[0]).toMatchObject({ roles: ["hod", "hr"], mandatory: true });
    expect(statusLineText(statusLine(t, NOW))).toBe("Waiting for the Department Head Bala Boss or HR · 1 day");
  });

  it("an old row with an unknown step start still says how long in all (open*)", () => {
    const t = at({
      kind: "missing_punch",
      timeline: {
        status: "pending",
        statusLabel: "Waiting for the Department Head",
        submitted: { at: null, by: { name: "Asha Kumar", role: "employee" } },
        steps: [
          step({
            key: "hod",
            label: "Department Head",
            roles: ["hod"],
            state: "pending",
            expected: { name: "SURESH R", phone: "9600577715", role: "hod" },
          }),
        ],
        current: {
          stepKey: "hod",
          label: "Waiting for the Department Head",
          expected: { name: "SURESH R", phone: "9600577715", role: "hod" },
          since: null,
          pendingSeconds: null,
          pendingText: null,
          pendingDays: null,
          openSeconds: 70 * D + 3 * H,
          openText: "70 days 3 h",
          openDays: 70,
        },
      },
    });
    const l = statusLine(t, NOW);
    expect(statusLineText(l)).toBe("Waiting for the Department Head SURESH R · 70 days in all");
    expect(l.tone).toBe("overdue");
    expect(l.pendingDays).toBe(70);
  });

  it("the server's note after the stage, and a settlement stage, are kept as they are", () => {
    const ticket = at({
      kind: "request",
      submittedAt: "2026-12-02T10:00:00+05:30",
      timeline: {
        status: "pending",
        statusLabel: "Waiting for HR · In review",
        steps: [step({ key: "hr", label: "HR", roles: ["hr"], state: "pending" })],
        current: {
          stepKey: "hr",
          label: "Waiting for HR",
          expected: { name: "HR", phone: null, role: "hr" },
          pendingSeconds: 2 * H,
        },
      },
    });
    expect(statusLineText(statusLine(ticket, NOW))).toBe("Waiting for HR · In review · 2 h");

    const advance = at({
      kind: "advance",
      submittedAt: "2026-12-02T07:00:00+05:30",
      timeline: {
        status: "pending",
        statusLabel: "In the settlement workflow · MD Review & Approval",
        steps: [step({ key: "hr", label: "HR", roles: ["hr"], state: "pending" })],
        current: {
          stepKey: "hr",
          label: "In the settlement workflow · MD Review & Approval",
          expected: { name: "Managing Director", phone: null, role: "md" },
          pendingSeconds: 5 * H,
        },
      },
    });
    expect(statusLine(advance, NOW).lead).toBe("In the settlement workflow · MD Review & Approval");
  });

  it("'Not reached' is not 'HOD skipped'; a real skip is", () => {
    const rejected = at({
      status: "rejected",
      rawStatus: "rejected",
      timeline: {
        status: "rejected",
        statusLabel: "Rejected by HR",
        steps: [
          step({
            key: "hod",
            label: "Department Head",
            roles: ["hod"],
            mandatory: false,
            state: "skipped",
            comment: "Not reached: rejected by HR first.",
          }),
          step({
            key: "hr",
            label: "HR",
            roles: ["hr"],
            state: "rejected",
            actor: { name: "Meena", role: "hr" },
            at: "2026-12-02T11:00:00+05:30",
            comment: "nooooooooooo",
          }),
        ],
        current: null,
        totalSeconds: 3 * H,
        totalText: "3 h",
        finishedAt: "2026-12-02T11:00:00+05:30",
        remarks: "nooooooooooo",
      },
    });
    const l = statusLine(rejected, NOW);
    expect(l.lead).toBe("Rejected by HR");
    expect(l.progress).toBeNull();
    expect(l.remark).toBe("nooooooooooo");

    const direct = at({
      status: "approved",
      rawStatus: "approved",
      timeline: {
        status: "approved",
        statusLabel: "Approved",
        steps: [
          step({
            key: "hod",
            label: "Department Head",
            roles: ["hod"],
            state: "skipped",
            comment: "Skipped: HR decided directly.",
          }),
          step({
            key: "hr",
            label: "HR",
            roles: ["hr"],
            state: "approved",
            actor: { name: "Meena HR", role: "hr" },
            comment: "Assigned by HR Meena HR",
          }),
        ],
        current: null,
      },
    });
    expect(statusLineText(statusLine(direct, NOW))).toBe("Approved · HOD skipped · HR");
  });

  it("an automatic rejection and an expired claim read as the server words them", () => {
    const auto = at({
      status: "rejected",
      rawStatus: "rejected",
      timeline: {
        status: "rejected",
        statusLabel: "Rejected automatically",
        steps: [
          step({
            key: "hod_or_hr",
            label: "Department Head or HR",
            roles: ["hod", "hr"],
            state: "rejected",
            actor: { name: "Automatic rejection", role: "system" },
            at: "2026-11-30T09:00:00+05:30",
          }),
        ],
        current: null,
      },
    });
    expect(statusLine(auto, NOW).lead).toBe("Rejected automatically");

    const expired = at({
      kind: "compensation_placement",
      status: "rejected",
      rawStatus: "rejected",
      timeline: {
        status: "expired",
        statusLabel: "Expired (its claim window ended)",
        steps: [
          step({
            key: "hod",
            label: "Department Head",
            state: "skipped",
            comment: "Not reached: the request expired first.",
          }),
          step({
            key: "system",
            label: "System",
            state: "rejected",
            actor: { name: null, role: "system" },
            comment: "Window ended",
          }),
        ],
        current: null,
        finishedAt: "2026-12-01T09:00:00+05:30",
        remarks: "Window ended",
      },
    });
    const l = statusLine(expired, NOW);
    expect(l.tone).toBe("closed");
    expect(statusLineText(l)).toBe(
      `Expired (its claim window ended) · ${whenShort("2026-12-01T09:00:00+05:30", NOW)} · “Window ended”`,
    );
    expect(expired.steps[1].actor).toEqual({ name: null, role: "system" });
  });

  it("a block the server could not build (null) falls back to the item's own keys", () => {
    const t = at({ timeline: null, contact: null });
    expect(t.source).toBe("derived");
    expect(t.current?.label).toBe("Waiting for the Department Head");
  });
});
