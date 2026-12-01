// `compDetail` blocks as the server sends them (owner brief 2026-12-02), for the tests of the panel and of the screens that
// show it.

/** A Type 2 OT claim the employee raised, approved by the Department Head and waiting for HR. */
export const OT_SHIFT_DETAIL = {
  type: "ot_shift",
  typeLabel: "OT shift compensation (Type 2)",
  earned: { date: "2026-11-16", label: "OT on Mon 16 Nov 2026" },
  requested: { date: "2026-12-03", label: "Thu 3 Dec 2026", portion: "full", shifts: 1 },
  submittedAt: "2026-11-25T10:00:08+05:30",
  submittedBy: { name: "Asha K", role: "employee" },
  raisedByRole: "employee",
  reason: "Stock count after the shift",
  why: "Worked 2 h 40 min past the shift end 19:00 (last punch 21:40)",
  value: { shifts: 0.5, minutes: null, text: "0.50 shift" },
  evidence: {
    earnedDay: {
      date: "2026-11-16",
      shift: { name: "General", start: "09:00", end: "19:00" },
      status: "present",
      statusLabel: "Present",
      firstPunch: "08:55",
      lastPunch: "21:40",
      punches: [
        { time: "08:55", type: "in", source: "biometric:HO", sourceLabel: "Biometric device", counted: true },
        { time: "13:02", type: "out", source: "geo", sourceLabel: "Geo punch (mobile)", counted: true },
        { time: "21:40", type: "ot", source: "on_duty", sourceLabel: "OT Punch 1", counted: false },
      ],
      extraMinutes: 160,
      note: null,
    },
    requestedDay: {
      date: "2026-12-03",
      shift: { name: "General", start: "09:00", end: "19:00" },
      status: "future",
      statusLabel: "Still to come",
      firstPunch: null,
      lastPunch: null,
      punches: [],
      isLate: null,
      lateMinutes: null,
      earns: null,
      note: "Still to come",
    },
  },
  status: "pending",
  statusLabel: "Pending",
  stage: "Waiting for HR",
  trail: [
    { role: "employee", roleLabel: "Employee", name: "Asha K", action: "submitted", at: "2026-11-25T10:00:08+05:30" },
    {
      role: "hod",
      roleLabel: "Department Head",
      name: "Suresh Raj",
      action: "approved",
      at: "2026-11-26T10:30:00+05:30",
      comment: "Count was needed",
    },
  ],
  decidedAt: null,
  remarks: "Count was needed",
  expiresOn: "2026-12-02",
};

/** Birthday Compensation, rejected by HR. */
export const BIRTHDAY_DETAIL = {
  type: "birthday_compensation",
  typeLabel: "Birthday Compensation",
  earned: { date: "2026-11-12", label: "Birthday on 12 Nov 2026" },
  requested: { date: "2026-11-20", label: "Fri 20 Nov 2026", portion: "first_half", shifts: 0.5 },
  submittedAt: "2026-11-18T09:15:00+05:30",
  submittedBy: { name: "Admin", role: "hr" },
  raisedByRole: "hr",
  reason: null,
  why: "Punched 09:02-18:10 on the birthday",
  value: { shifts: null, minutes: null, text: "0.50 day" },
  evidence: { earnedDay: null, requestedDay: null },
  status: "rejected",
  statusLabel: "Rejected",
  stage: null,
  trail: [
    { role: "hr", name: "Admin", action: "submitted", at: "2026-11-18T09:15:00+05:30" },
    { role: "hr", name: "Meena", action: "rejected", at: "2026-11-19T11:00:00+05:30", comment: "Month end rush" },
  ],
  decidedAt: "2026-11-19T11:00:00+05:30",
  remarks: "Month end rush",
  expiresOn: null,
};
