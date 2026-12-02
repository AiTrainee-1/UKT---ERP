import type {
  BalanceDetail,
  BalanceListRow,
  BirthdayCompBlock,
  BirthdayCompDay,
  BirthdayCompEntitlement,
  BirthdayCompPortion,
  BirthdayCompUse,
  BirthdayOutcome,
  BirthdayRow,
  BirthdaysResponse,
  CompensationClaim,
  CompensationCreditRow,
  CompensationReport,
  CompensationWindow,
  HolidayWorkEligibleEmployee,
  HolidayWorkEligibleResponse,
  HolidayWorkMonthDay,
  LedgerRow,
  OvertimeConfig,
  OvertimeRow,
  PlacementCalendar,
  PlacementDay,
  PlacementItem,
  PlacementSource,
  ReportPeriod,
  ReportRow,
  ReportSection,
  ReportType,
} from "@/lib/api-client/custom-hooks";
import type { CompensationSettings } from "@/lib/api-client/custom-hooks";
import type { ApprovalProgress } from "@/lib/approval-workflow";
import { REPORT_TYPES } from "./history/history-logic";

// A small, realistic October 2026 for the render tests of the Compensation page (today is Wednesday 14 October; Sunday 11
// October is the day somebody worked): staff with Type 1 allowances, Type 2 candidates, an assigned and a rejected record
// and two older records; the announcements, claims and balances; the birthdays; and a report with every type.

export const TODAY = "2026-10-14";
export const SUNDAY = "2026-10-11";

// ── OT ──

export const ot = (id: number, over: Partial<OvertimeRow> = {}): OvertimeRow => ({
  id,
  employeeId: 10 + id,
  employeeCode: `E${10 + id}`,
  employeeName: `Employee ${id}`,
  department: "Sales",
  date: "2026-10-05",
  shiftEndTime: "17:30",
  lastPunchOut: "19:00",
  lastPunchNextDay: false,
  otMinutes: 90,
  otType: "allowance",
  allowanceMinutes: 30,
  suggestedShifts: null,
  shifts: null,
  claimDate: null,
  status: "auto",
  statusLabel: "Automatic",
  compensationType: null,
  announcedBy: null,
  announcedAt: null,
  allowanceUsed: false,
  usedOn: null,
  usedMinutes: null,
  allowanceStatus: null,
  canAssign: false,
  ...over,
});

export const OT_ROWS: OvertimeRow[] = [
  // Type 1
  ot(1, {
    employeeId: 11,
    employeeCode: "E11",
    employeeName: "Asha Kumar",
    date: "2026-10-06",
    allowanceUsed: true,
    allowanceStatus: "used",
    usedOn: "2026-10-07",
    usedMinutes: 18,
  }),
  ot(2, {
    employeeId: 12,
    employeeCode: "E12",
    employeeName: "Bala Raj",
    department: "Cutting",
    date: "2026-10-07",
    lastPunchOut: "19:30",
    otMinutes: 120,
    allowanceMinutes: 60,
    allowanceStatus: "not_used",
  }),
  // Type 2 waiting for HR
  ot(3, {
    employeeId: 13,
    employeeCode: "E13",
    employeeName: "Chitra Devi",
    date: "2026-10-05",
    lastPunchOut: "21:30",
    otMinutes: 240,
    otType: "shift",
    allowanceMinutes: 0,
    suggestedShifts: 0.5,
    status: "detected",
    statusLabel: "Detected",
    allowanceUsed: null,
    canAssign: true,
  }),
  ot(4, {
    employeeId: 11,
    employeeCode: "E11",
    employeeName: "Asha Kumar",
    date: "2026-10-09",
    lastPunchOut: "01:00",
    lastPunchNextDay: true,
    otMinutes: 450,
    otType: "shift",
    allowanceMinutes: 0,
    suggestedShifts: 0.75,
    status: "detected",
    statusLabel: "Detected",
    allowanceUsed: null,
    canAssign: true,
  }),
  // Type 2 assigned and rejected
  ot(5, {
    employeeId: 14,
    employeeCode: "E14",
    employeeName: "Dev Anand",
    department: "Cutting",
    date: "2026-10-02",
    lastPunchOut: "21:10",
    otMinutes: 220,
    otType: "shift",
    allowanceMinutes: 0,
    suggestedShifts: 0.5,
    shifts: 0.5,
    claimDate: "2026-10-12",
    status: "announced",
    statusLabel: "Assigned",
    compensationType: "relaxation",
    announcedBy: "Meena",
    announcedAt: "2026-10-10T09:00:00+05:30",
    allowanceUsed: null,
  }),
  ot(6, {
    employeeId: 12,
    employeeCode: "E12",
    employeeName: "Bala Raj",
    department: "Cutting",
    date: "2026-10-03",
    lastPunchOut: "21:40",
    otMinutes: 250,
    otType: "shift",
    allowanceMinutes: 0,
    suggestedShifts: 0.5,
    status: "rejected",
    statusLabel: "Rejected",
    allowanceUsed: null,
  }),
  // older records
  ot(7, {
    employeeId: 15,
    employeeCode: "E15",
    employeeName: "Esha Rao",
    date: "2026-10-01",
    otMinutes: 180,
    otType: "legacy",
    allowanceMinutes: 0,
    status: "announced",
    statusLabel: "Announced",
    compensationType: "pay",
    announcedBy: "Meena",
    allowanceUsed: null,
  }),
  ot(8, {
    employeeId: 15,
    employeeCode: "E15",
    employeeName: "Esha Rao",
    date: "2026-10-08",
    otMinutes: 200,
    otType: "legacy",
    allowanceMinutes: 0,
    status: "detected",
    statusLabel: "Detected",
    allowanceUsed: null,
  }),
];

export const OT_CONFIG: OvertimeConfig = {
  masterEnabled: true,
  allowanceEnabled: true,
  shiftEnabled: true,
  relaxationEnabled: true,
  payEnabled: true,
  shiftMinExtraMinutes: 150,
};

/** What GET /api/compensation/config answers: the rules the "How it is worked out" notes read. */
export const CONFIG: CompensationSettings = {
  masterEnabled: true,
  allowance: { enabled: true, effectiveFrom: "2026-10-01" },
  shift: { enabled: true, minExtraMinutes: 150, relaxationEnabled: true, payEnabled: true },
  windows: { enabled: true },
  holidayWork: { enabled: true },
  birthday: { enabled: true, effectiveFrom: "2026-10-01" },
  allowanceRules: [
    { id: 1, label: "1 hour", enabled: true, minExtraMinutes: 60, allowanceMinutes: 30, sortOrder: 1 },
    { id: 2, label: "2 hours", enabled: true, minExtraMinutes: 120, allowanceMinutes: 60, sortOrder: 2 },
  ],
  shiftRules: [
    { id: 5, label: "Up to 9:00 PM", enabled: true, untilMinutes: 1260, shifts: 0.25, sortOrder: 1 },
    { id: 6, label: "Up to midnight", enabled: true, untilMinutes: 1440, shifts: 0.5, sortOrder: 2 },
    { id: 7, label: "No limit", enabled: true, untilMinutes: null, shifts: 1, sortOrder: 3 },
  ],
  updatedBy: null,
  updatedAt: null,
};

// ── Windows ──

export const windowOf = (id: number, over: Partial<CompensationWindow> = {}): CompensationWindow => ({
  id,
  date: "2026-10-20",
  kind: "late_in",
  kindLabel: "Late-in",
  time: "10:30",
  reason: "Heavy rain",
  branchId: null,
  branch: null,
  departmentId: null,
  department: null,
  employeeIds: [],
  employeeCount: 0,
  covers: 214,
  allStaff: true,
  announcedBy: "Meena",
  createdAt: "2026-10-13T08:00:00+05:30",
  canDelete: true,
  ...over,
});

// Since the claim workflow any announcement can be removed, a past day and an older Compensation Day included: the server
// says so per row (`canDelete`, with `deleteBlockedReason` when it cannot).
export const WINDOWS: CompensationWindow[] = [
  windowOf(901),
  windowOf(900, {
    date: "2026-10-10",
    kind: "early_out",
    kindLabel: "Early-out",
    time: "16:00",
    reason: "Transport strike",
    canDelete: true,
    deleteBlockedReason: null,
  }),
  windowOf(899, {
    date: "2026-09-20",
    kind: "day",
    kindLabel: "Day exemption",
    time: null,
    reason: "Festival",
    canDelete: true,
    deleteBlockedReason: null,
  }),
];

// ── Holiday / Sunday work ──

const claimApproval = (state: "pending" | "approved" | "rejected", by?: string): ApprovalProgress => ({
  workflow: "holiday_work",
  label: "Holiday / Sunday work compensation",
  enabled: true,
  steps: [
    {
      roles: ["hod"],
      mandatory: true,
      label: "HOD",
      index: 0,
      state,
      ...(by ? { by, at: "2026-10-12T10:00:00+05:30", decidedBy: "hod" as const } : {}),
    },
  ],
  currentStep: state === "pending" ? 0 : null,
  waitingFor: state === "pending" ? ["hod"] : [],
  canAct: { hod: state === "pending", hr: false },
  canReject: { hod: state === "pending", hr: false },
});

export const claim = (id: number, over: Partial<CompensationClaim> = {}): CompensationClaim => ({
  id,
  employeeId: 20 + id,
  employeeCode: `E${20 + id}`,
  employeeName: `Worker ${id}`,
  department: "Cutting",
  departmentId: 3,
  designation: null,
  branch: "Head Office",
  branchId: 2,
  employmentType: "staff",
  workDate: SUNDAY,
  dayKind: "sunday",
  holidayName: null,
  shifts: 0.5,
  reason: "Dispatch rush",
  status: "pending",
  requestedBy: "Meena",
  reviewedBy: null,
  reviewComment: null,
  reviewedAt: null,
  createdAt: "2026-10-12T06:00:00+00:00",
  hodName: "Suresh Raj",
  credited: false,
  approval: claimApproval("pending"),
  kind: "holiday_work",
  kindLabel: null,
  raisedByRole: "hr",
  minutes: null,
  overtime: null,
  overtimeRecordId: null,
  useDate: null,
  appliesOn: null,
  ledger: null,
  statusLabel: null,
  ...over,
});

/** The claims of every kind (Claims lists them all): three of Sunday work, then OT, birthday and a use of the balance. */
export const CLAIMS: CompensationClaim[] = [
  claim(3001, { employeeId: 23, employeeCode: "E23", employeeName: "Hari Om" }),
  claim(3002, {
    employeeId: 24,
    employeeCode: "E24",
    employeeName: "Indu Nair",
    shifts: 1,
    status: "approved",
    reviewedBy: "Suresh Raj",
    reviewedAt: "2026-10-12T05:00:00+00:00",
    credited: true,
    approval: claimApproval("approved", "Suresh Raj"),
    department: "Sales",
    departmentId: 1,
    ledger: { id: 20, type: "credit", shifts: 1, date: "2026-10-12", source: "holiday_work" },
  }),
  claim(3003, {
    employeeId: 25,
    employeeCode: "E25",
    employeeName: "Jai Singh",
    status: "rejected",
    reviewedBy: "Suresh Raj",
    reviewedAt: "2026-10-12T05:30:00+00:00",
    reviewComment: "Not authorised",
    approval: claimApproval("rejected", "Suresh Raj"),
  }),
  claim(3004, {
    employeeId: 11,
    employeeCode: "E11",
    employeeName: "Asha Kumar",
    department: "Sales",
    departmentId: 1,
    kind: "ot_allowance",
    workDate: "2026-10-07",
    shifts: 0,
    minutes: 60,
    reason: "Stayed for the audit",
    raisedByRole: "employee",
    requestedBy: "Asha Kumar",
    overtimeRecordId: 2,
    overtime: { date: "2026-10-07", shiftEnd: "17:30", lastPunch: "19:30", lastPunchNextDay: false, extraMinutes: 120 },
  }),
  claim(3005, {
    employeeId: 13,
    employeeCode: "E13",
    employeeName: "Chitra Devi",
    kind: "ot_shift",
    workDate: "2026-10-05",
    shifts: 0.5,
    reason: "Shipment",
    status: "approved",
    reviewedBy: "Suresh Raj",
    reviewedAt: "2026-10-06T05:00:00+00:00",
    credited: true,
    approval: claimApproval("approved", "Suresh Raj"),
    overtimeRecordId: 3,
    overtime: { date: "2026-10-05", shiftEnd: "17:30", lastPunch: "02:10", lastPunchNextDay: true, extraMinutes: 520 },
    ledger: { id: 15, type: "credit", shifts: 0.5, date: "2026-10-06", source: "ot_shift" },
  }),
  claim(3006, {
    employeeId: 34,
    employeeCode: "E34",
    employeeName: "Priya Menon",
    department: "Sales",
    departmentId: 1,
    kind: "birthday",
    workDate: "2026-10-13",
    shifts: 1,
    reason: "Worked on my birthday",
    raisedByRole: "employee",
    requestedBy: "Priya Menon",
  }),
  claim(3007, {
    employeeId: 21,
    employeeCode: "E21",
    employeeName: "Fara Khan",
    kind: "use_balance",
    workDate: "2026-10-16",
    useDate: "2026-10-16",
    shifts: 0.5,
    reason: "Family function",
  }),
];

/** The Sundays and holidays of October 2026 (and September), as GET /holiday-work/month sends them, by "YYYY-MM". */
const monthDay = (date: string, weekLabel: string, over: Partial<HolidayWorkMonthDay> = {}): HolidayWorkMonthDay => ({
  date,
  kind: "sunday",
  holidayName: null,
  weekLabel,
  worked: 0,
  eligible: 0,
  claimed: { pending: 0, approved: 0 },
  ...over,
});

export const MONTH_DAYS: Record<string, HolidayWorkMonthDay[]> = {
  "2026-10": [
    monthDay("2026-10-02", "Week 1", {
      kind: "holiday",
      holidayName: "Gandhi Jayanti",
      worked: 1,
      claimed: { pending: 0, approved: 1 },
    }),
    monthDay("2026-10-04", "Week 1", { worked: 2, eligible: 1, claimed: { pending: 0, approved: 1 } }),
    monthDay(SUNDAY, "Week 2", { worked: 3, eligible: 2, claimed: { pending: 1, approved: 1 } }),
    monthDay("2026-10-18", "Week 3"),
    monthDay("2026-10-25", "Week 4"),
  ],
  "2026-09": [
    monthDay("2026-09-06", "Week 1", { worked: 1 }),
    monthDay("2026-09-13", "Week 2"),
    monthDay("2026-09-20", "Week 3", { worked: 2, eligible: 2 }),
    monthDay("2026-09-27", "Week 4"),
  ],
};

const person = (
  code: string,
  name: string,
  over: Partial<HolidayWorkEligibleEmployee> = {},
): HolidayWorkEligibleEmployee => ({
  employeeId: Number(code.slice(1)),
  employeeCode: code,
  employeeName: name,
  department: "Cutting",
  departmentId: 3,
  designation: null,
  branch: "Head Office",
  branchId: 2,
  employmentType: "staff",
  punchCount: 2,
  firstPunch: "09:00",
  lastPunch: "17:30",
  spanMinutes: 510,
  attendanceStatus: "present",
  eligible: true,
  reason: null,
  claim: null,
  ...over,
});

export const ELIGIBLE_SUNDAY: HolidayWorkEligibleResponse = {
  date: SUNDAY,
  dayKind: "sunday",
  holidayName: null,
  claimable: true,
  message: null,
  maxAgeDays: 45,
  earliestDate: "2026-08-30",
  enabled: { master: true, holidayWork: true, workflow: true, canRaise: true },
  counts: { worked: 3, eligible: 2 },
  employees: [
    person("E21", "Fara Khan"),
    person("E22", "Gopal Das", { punchCount: 4, firstPunch: "10:00", lastPunch: "14:00", spanMinutes: 240 }),
    person("E23", "Hari Om", {
      eligible: false,
      reason: "Hari Om already has a claim for 11 Oct 2026 that is pending.",
      claim: { id: 3001, status: "pending", shifts: 0.5 },
    }),
  ],
};

export const ELIGIBLE_FIRST_SUNDAY: HolidayWorkEligibleResponse = {
  ...ELIGIBLE_SUNDAY,
  date: "2026-10-04",
  counts: { worked: 1, eligible: 1 },
  employees: [person("E27", "Lata Roy")],
};

export const ELIGIBLE_WEEKDAY: HolidayWorkEligibleResponse = {
  ...ELIGIBLE_SUNDAY,
  date: "2026-10-13",
  dayKind: null,
  claimable: false,
  message: "13 Oct 2026 is neither a Sunday nor a declared holiday, so there is no holiday work to claim.",
  counts: { worked: 0, eligible: 0 },
  employees: [],
};

// ── Balance ──

const balanceRow = (
  id: number,
  name: string,
  department: string,
  departmentId: number,
  figures: Pick<BalanceListRow, "earned" | "used" | "pending" | "available"> & { expired?: number },
): BalanceListRow => ({
  expired: 0,
  employeeId: id,
  employeeCode: `E${id}`,
  employeeName: name,
  department,
  departmentId,
  branch: "Head Office",
  branchId: 2,
  lastActivity: "2026-10-12",
  ...figures,
});

export const BALANCES: BalanceListRow[] = [
  balanceRow(21, "Fara Khan", "Cutting", 3, { earned: 2, used: 0.5, pending: 0.5, available: 1 }),
  balanceRow(24, "Indu Nair", "Sales", 1, { earned: 1, used: 0.75, pending: 0, available: 0.25 }),
  balanceRow(26, "Kiran Paul", "Sales", 1, { earned: 1, used: 1, pending: 0, available: 0 }),
];

export const LEDGERS: Record<number, BalanceDetail> = {
  21: {
    employeeId: 21,
    employeeCode: "E21",
    employeeName: "Fara Khan",
    balance: 1.5,
    earned: 2,
    used: 0.5,
    pending: 0.5,
    available: 1,
    entries: [
      {
        id: 12,
        type: "debit",
        shifts: 0.5,
        date: "2026-10-09",
        source: "redemption",
        note: "Redeemed on 2026-10-09",
        createdBy: "Meena",
        createdAt: "2026-10-08T10:00:00+05:30",
        counted: true,
      },
      {
        id: 9,
        type: "credit",
        shifts: 1,
        date: "2026-10-04",
        source: "holiday_work",
        note: null,
        createdBy: "HOD",
        createdAt: "2026-10-05T10:00:00+05:30",
        counted: true,
        claim: { id: 2990, kind: "holiday_work", status: "approved" },
      },
      {
        id: null,
        type: "credit",
        shifts: 1,
        date: "2026-09-12",
        source: "legacy_credit",
        note: "Alternative Day credit from an earlier overtime announcement",
        createdBy: null,
        createdAt: null,
        counted: true,
        legacyCreditId: 4,
      },
    ],
  },
  24: { employeeId: 24, employeeCode: "E24", employeeName: "Indu Nair", balance: 0.25, entries: [] },
};

/** The ledger (Credits): credits and debits of every balance, each with the claim that made it. */
const ledgerRow = (id: number, over: Partial<LedgerRow>): LedgerRow => ({
  id,
  employeeId: 21,
  employeeCode: "E21",
  employeeName: "Fara Khan",
  department: "Cutting",
  departmentId: 3,
  branch: "Head Office",
  branchId: 2,
  type: "credit",
  shifts: 1,
  date: "2026-10-04",
  source: "holiday_work",
  sourceLabel: null,
  note: null,
  createdBy: "Suresh Raj",
  createdAt: "2026-10-05T10:00:00+05:30",
  counted: true,
  claim: null,
  overtimeRecordId: null,
  overtime: null,
  ...over,
});

export const LEDGER: LedgerRow[] = [
  ledgerRow(20, {
    employeeId: 24,
    employeeCode: "E24",
    employeeName: "Indu Nair",
    department: "Sales",
    departmentId: 1,
    date: "2026-10-12",
    claim: { id: 3002, kind: "holiday_work", status: "approved" },
  }),
  ledgerRow(15, {
    employeeId: 13,
    employeeCode: "E13",
    employeeName: "Chitra Devi",
    shifts: 0.5,
    date: "2026-10-06",
    source: "ot_shift",
    claim: { id: 3005, kind: "ot_shift", status: "approved" },
    overtimeRecordId: 3,
  }),
  ledgerRow(12, {
    type: "debit",
    shifts: 0.5,
    date: "2026-10-09",
    source: "redemption",
    note: "Redeemed on 2026-10-09",
    createdBy: "Meena",
  }),
  ledgerRow(9, { claim: { id: 2990, kind: "holiday_work", status: "approved" } }),
  ledgerRow(7, {
    employeeId: 26,
    employeeCode: "E26",
    employeeName: "Kiran Paul",
    department: "Sales",
    departmentId: 1,
    date: "2026-09-27",
    source: "birthday",
    claim: { id: 2980, kind: "birthday", status: "approved" },
  }),
];

export const CREDITS: CompensationCreditRow[] = [
  {
    id: 4,
    employeeId: 21,
    employeeCode: "E21",
    employeeName: "Fara Khan",
    status: "available",
    usedDate: null,
    sourceDate: "2026-09-12",
    createdAt: "2026-09-13T10:00:00+05:30",
  },
  {
    id: 5,
    employeeId: 27,
    employeeCode: "E27",
    employeeName: "Lata Roy",
    status: "used",
    usedDate: "2026-09-30",
    sourceDate: "2026-09-02",
    createdAt: "2026-09-03T10:00:00+05:30",
  },
];

// ── Birthdays ──

const birthday = (code: string, name: string, day: string, over: Partial<BirthdayRow> = {}): BirthdayRow => ({
  employeeId: Number(code.slice(1)),
  employeeCode: code,
  employeeName: name,
  department: "Sales",
  departmentId: 1,
  designation: null,
  branch: "Head Office",
  branchId: 2,
  employmentType: "staff",
  birthday: day,
  weekday: "Wednesday",
  benefits: true,
  reason: null,
  attendanceStatus: "present",
  applied: true,
  compensationKind: "birthday",
  firstPunch: "10:40",
  lastPunch: "16:00",
  shiftsEarned: 1,
  ...over,
});

/** The `birthdayCompensation` block of a worked October birthday (1.00 day placed on October days, requested by 8 Nov:
 *  the claim deadline of 2026-12-02). */
export const compBlock = (over: Partial<BirthdayCompBlock> = {}): BirthdayCompBlock => ({
  state: "available",
  label: "1.00 day to place by 8 Nov",
  total: 1,
  held: 0,
  used: 0,
  available: 1,
  lapsed: 0,
  windowFrom: "2026-10-01",
  lapsesOn: "2026-11-08",
  claimBy: "2026-11-08",
  windowTo: "2026-10-31",
  windowOpen: true,
  uses: [],
  ...over,
});

// Mala worked on her birthday today (1.00 day of Birthday Compensation to place); Naveen was absent (paid birthday leave);
// Priya worked and claimed a birthday credit from her app before the change (waiting for the HOD); Kavya worked hers and
// placed all of it (a first half approved, a second half waiting); Omar's falls on a Sunday (nothing); Ravi's is still to
// come (month only).
const BIRTHDAYS_TODAY: BirthdayRow[] = [
  birthday("E31", "Mala Iyer", TODAY, {
    outcome: "comp_to_place",
    applied: false,
    compensationKind: null,
    claimable: false,
    canPlace: true,
    birthdayCompensation: compBlock(),
  }),
];
const BIRTHDAYS_WEEK: BirthdayRow[] = [
  birthday("E32", "Naveen Das", "2026-10-12", {
    weekday: "Monday",
    outcome: "paid_leave",
    attendanceStatus: "absent",
    firstPunch: null,
    lastPunch: null,
  }),
  birthday("E34", "Priya Menon", "2026-10-13", {
    weekday: "Tuesday",
    outcome: "credit_pending",
    applied: false,
    compensationKind: null,
    firstPunch: "09:10",
    lastPunch: "18:00",
    claim: { id: 3006, status: "pending", shifts: 1, kind: "birthday" },
    claimable: false,
    canPlace: false,
    birthdayCompensation: compBlock({ state: "credit_claim", label: "Birthday credit claim", total: 0, available: 0 }),
  }),
  birthday("E36", "Kavya Rao", "2026-10-12", {
    weekday: "Monday",
    outcome: "comp_placed",
    applied: false,
    compensationKind: null,
    firstPunch: "09:02",
    lastPunch: "17:40",
    claimable: false,
    canPlace: false,
    birthdayCompensation: compBlock({
      state: "placed",
      label: "Placed: 7 Oct (first half, approved), 20 Oct (second half, pending)",
      held: 0.5,
      used: 0.5,
      available: 0,
      uses: [
        {
          id: 41,
          useDate: "2026-10-07",
          portion: "first_half",
          portionLabel: "First half",
          days: 0.5,
          status: "approved",
          statusKey: "approved",
          statusLabel: "Approved: first half paid on 7 Oct",
        },
        {
          id: 42,
          useDate: "2026-10-20",
          portion: "second_half",
          portionLabel: "Second half",
          days: 0.5,
          status: "pending",
          statusKey: "pending_hr",
          statusLabel: "Approved by the Department Head, waiting for HR",
        },
      ],
    }),
  }),
  ...BIRTHDAYS_TODAY,
  birthday("E33", "Omar Ali", "2026-10-18", {
    outcome: "off_day",
    weekday: "Sunday",
    benefits: false,
    reason: "18 Oct 2026 is a Sunday: it is already a day off.",
    attendanceStatus: null,
    applied: false,
    compensationKind: null,
    firstPunch: null,
    lastPunch: null,
    shiftsEarned: null,
  }),
];

const BIRTHDAYS_MONTH: BirthdayRow[] = [
  ...BIRTHDAYS_WEEK,
  birthday("E35", "Ravi Shankar", "2026-10-22", {
    weekday: "Thursday",
    outcome: "upcoming",
    benefits: false,
    attendanceStatus: null,
    applied: false,
    compensationKind: null,
    firstPunch: null,
    lastPunch: null,
    shiftsEarned: null,
  }),
];

/** GET /api/compensation/birthdays: the period's birthdays, with the department / search / outcome filters applied. */
export function birthdaysOf(
  period: ReportPeriod,
  date: string,
  enabled = true,
  qs: URLSearchParams = new URLSearchParams(),
): BirthdaysResponse {
  const range =
    period === "today"
      ? { from: date, to: date }
      : period === "week"
        ? { from: "2026-10-12", to: "2026-10-18" }
        : { from: "2026-10-01", to: "2026-10-31" };
  const all = period === "today" ? BIRTHDAYS_TODAY : period === "week" ? BIRTHDAYS_WEEK : BIRTHDAYS_MONTH;
  const dept = qs.get("departmentId");
  const q = (qs.get("q") ?? "").toLowerCase();
  const scoped = all.filter(
    (r) =>
      (!dept || String(r.departmentId) === dept) &&
      (!q || r.employeeName.toLowerCase().includes(q) || r.employeeCode.toLowerCase().includes(q)),
  );
  const byOutcome: Partial<Record<BirthdayOutcome, number>> = {};
  for (const r of scoped) if (r.outcome) byOutcome[r.outcome] = (byOutcome[r.outcome] ?? 0) + 1;
  const outcome = qs.get("outcome");
  const results = scoped.filter((r) => !outcome || r.outcome === outcome);
  return {
    period,
    date,
    ...range,
    enabled: { master: true, birthday: enabled, effectiveFrom: "2026-10-01", claimsFrom: "2026-10-01" },
    count: results.length,
    benefitCount: results.filter((r) => r.benefits).length,
    results: JSON.parse(JSON.stringify(results)) as BirthdayRow[],
    summary: { byOutcome },
  };
}

// ── Birthday Compensation on a chosen date (the "Choose date for employee" dialog) ──

const HALVES = { first: "09:00-13:00", second: "14:00-18:00" };
const OCTOBER_WEEKDAYS = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"]; // 1 Oct 2026 is a Thursday

const compDay = (date: string, over: Partial<BirthdayCompDay> = {}): BirthdayCompDay => {
  const n = Number(date.slice(8, 10));
  return {
    date,
    weekday: OCTOBER_WEEKDAYS[(n - 1) % 7],
    status: "future",
    label: "Still to come",
    selectable: true,
    portions: ["full", "first_half", "second_half"],
    suggested: "full",
    reason: null,
    worked: null,
    firstPunch: null,
    lastPunch: null,
    manual: false,
    halves: HALVES,
    placed: [],
    ...over,
  };
};

const refused = (status: string, label: string, reason: string): Partial<BirthdayCompDay> => ({
  status,
  label,
  selectable: false,
  portions: [],
  suggested: null,
  reason,
  halves: null,
});

/** Every day of October 2026 as the server offers it for a birthday on Wednesday 14 October (today). */
export function octoberDays(): BirthdayCompDay[] {
  const days: BirthdayCompDay[] = [];
  for (let n = 1; n <= 31; n++) {
    const date = `2026-10-${String(n).padStart(2, "0")}`;
    const weekday = OCTOBER_WEEKDAYS[(n - 1) % 7];
    let over: Partial<BirthdayCompDay> = {};
    if (weekday === "Sun") over = refused("off_day", "Sunday", "A Sunday is already a day off: choose a working day.");
    else if (n === 1) over = { status: "absent", label: "Absent" };
    else if (n === 2)
      over = refused(
        "holiday",
        "Holiday: Gandhi Jayanti",
        "Friday 2 Oct 2026 is a declared holiday (Gandhi Jayanti): choose a working day.",
      );
    else if (n === 5)
      over = {
        status: "half_shift",
        label: "Half Day · worked the morning",
        portions: ["second_half", "full"],
        suggested: "second_half",
        reason: "On Monday 5 Oct 2026 only a second half or full day can be placed.",
        worked: "morning",
        firstPunch: "09:00",
        lastPunch: "13:00",
      };
    else if (n === 7) over = { status: "on_leave", label: "On Leave · Sick Leave" };
    else if (n === 9)
      over = refused(
        "casual_leave",
        "Casual Leave",
        "Friday 9 Oct 2026 already holds Casual Leave: choose another day.",
      );
    else if (n === 14)
      over = refused(
        "birthday",
        "Birthday",
        "The birthday itself cannot be chosen: choose another day of October 2026.",
      );
    else if (n < 14)
      over = {
        ...refused(
          "present",
          "Present",
          `${weekday} ${n} Oct 2026: Mala Iyer was present this day (a full day worked): there is nothing to make up.`,
        ),
        firstPunch: "09:00",
        lastPunch: "18:00",
      };
    days.push(compDay(date, over));
  }
  return days;
}

/** A placement as the server returns it (HR's view). */
export const compUse = (id: number, over: Partial<BirthdayCompUse> = {}): BirthdayCompUse => ({
  id,
  kind: "birthday_compensation",
  employeeId: 31,
  employeeCode: "E31",
  employeeName: "Mala Iyer",
  department: "Sales",
  departmentId: 1,
  branch: "Head Office",
  branchId: 2,
  birthday: TODAY,
  useDate: "2026-10-20",
  portion: "first_half",
  portionLabel: "First half",
  days: 0.5,
  status: "pending",
  statusKey: "pending",
  statusLabel: "Waiting for the Department Head",
  reason: null,
  raisedByRole: "hr",
  requestedBy: "Meena",
  createdAt: "2026-10-14T06:00:00+00:00",
  reviewedBy: null,
  reviewedAt: null,
  reviewComment: null,
  canWithdraw: true,
  approval: null,
  ...over,
});

/**
 * Every Birthday Compensation use of October 2026 (GET /birthday-compensation/uses, the Applied and Redeemed tabs): Kavya's
 * first half approved by both, her second half waiting for HR, a day HR placed for Mala waiting for the Department Head,
 * Deepa's day rejected with a remark, and Arun's withdrawn.
 */
export const BIRTHDAY_USES: BirthdayCompUse[] = [
  compUse(41, {
    employeeId: 36,
    employeeCode: "E36",
    employeeName: "Kavya Rao",
    birthday: "2026-10-12",
    useDate: "2026-10-07",
    status: "approved",
    statusKey: "approved",
    statusLabel: "Approved: first half paid on 7 Oct",
    raisedByRole: "employee",
    requestedBy: "Kavya Rao",
    createdAt: "2026-10-05T04:30:00+00:00",
    hodName: "Suresh Raj",
    hodReviewedBy: "Suresh Raj",
    hodReviewedAt: "2026-10-05T06:00:00+00:00",
    hrReviewedBy: "Meena",
    hrReviewedAt: "2026-10-06T05:00:00+00:00",
    canWithdraw: false,
  }),
  compUse(42, {
    employeeId: 36,
    employeeCode: "E36",
    employeeName: "Kavya Rao",
    birthday: "2026-10-12",
    useDate: "2026-10-20",
    portion: "second_half",
    portionLabel: "Second half",
    statusKey: "pending_hr",
    statusLabel: "Approved by the Department Head, waiting for HR",
    raisedByRole: "employee",
    requestedBy: "Kavya Rao",
    hodName: "Suresh Raj",
    hodReviewedBy: "Suresh Raj",
    hodReviewedAt: "2026-10-13T05:00:00+00:00",
    canWithdraw: false,
  }),
  compUse(43, {
    hodName: "Suresh Raj",
    compDetail: {
      type: "birthday_compensation",
      typeLabel: "Birthday Compensation",
      earned: { date: "2026-10-14", label: "Birthday on 14 Oct 2026" },
      requested: { date: "2026-10-20", label: "Tue 20 Oct 2026", portion: "first_half", shifts: 0.5 },
      submittedAt: "2026-10-14T11:30:00+05:30",
      submittedBy: { name: "Meena", role: "hr" },
      raisedByRole: "hr",
      reason: "Asked at the desk",
      why: "Punched 10:40-16:00 on the birthday",
      value: { shifts: null, minutes: null, text: "0.50 day" },
      evidence: { earnedDay: null, requestedDay: null },
      status: "pending",
      statusLabel: "Waiting for the Department Head",
      stage: "Waiting for the Department Head",
      trail: [{ role: "hr", name: "Meena", action: "submitted", at: "2026-10-14T11:30:00+05:30" }],
      decidedAt: null,
      remarks: null,
      expiresOn: "2026-11-08",
    },
  }),
  compUse(44, {
    employeeId: 38,
    employeeCode: "E38",
    employeeName: "Deepa Joshi",
    birthday: "2026-10-09",
    useDate: "2026-10-16",
    portion: "full",
    portionLabel: "Full day",
    days: 1,
    status: "rejected",
    statusKey: "rejected",
    statusLabel: "Not approved",
    raisedByRole: "employee",
    requestedBy: "Deepa Joshi",
    hodName: "Suresh Raj",
    hodReviewedBy: "Suresh Raj",
    hodReviewComment: "Audit week, choose another day",
    reviewedBy: "Suresh Raj",
    reviewComment: "Audit week, choose another day",
    canWithdraw: false,
  }),
  compUse(45, {
    employeeId: 39,
    employeeCode: "E39",
    employeeName: "Arun Pillai",
    birthday: "2026-10-03",
    useDate: "2026-10-21",
    portion: "full",
    portionLabel: "Full day",
    days: 1,
    status: "withdrawn",
    statusKey: "withdrawn",
    statusLabel: "Withdrawn",
    withdrawnBy: "Meena",
    withdrawnAt: "2026-10-12T05:00:00+00:00",
    canWithdraw: false,
  }),
];

/** GET /api/compensation/birthday-compensation?employeeId=31&year=2026: Mala's October, nothing placed yet. */
export function malaEntitlement(over: Partial<BirthdayCompEntitlement> = {}): BirthdayCompEntitlement {
  return {
    employeeId: 31,
    employeeCode: "E31",
    employeeName: "Mala Iyer",
    department: "Sales",
    branch: "Head Office",
    birthday: TODAY,
    birthdayText: "Wednesday 14 Oct 2026",
    weekday: "Wednesday",
    month: { year: 2026, month: 10, label: "October 2026", from: "2026-10-01", to: "2026-10-31" },
    state: "available",
    stateLabel: "To place",
    message:
      "Mala Iyer worked on the birthday (Wednesday 14 Oct 2026): 1.00 day of Birthday Compensation to place on a day (or two halves) of October 2026. Request it by 8 Nov; what is not requested by then lapses.",
    worked: true,
    dayStatus: "present",
    days: { total: 1, held: 0, used: 0, available: 1, lapsed: 0 },
    windowOpen: true,
    lapsesOn: "2026-11-08",
    claimBy: "2026-11-08",
    canPlace: true,
    placeMessage: null,
    portions: (["full", "first_half", "second_half"] as BirthdayCompPortion[]).map((key) => ({
      key,
      label: key === "full" ? "Full day" : key === "first_half" ? "First half" : "Second half",
      days: key === "full" ? 1 : 0.5,
    })),
    uses: [],
    eligibleDates: octoberDays(),
    creditClaim: null,
    approvalPath: "Employee or HR → HOD → HR",
    workflowEnabled: true,
    isStaff: true,
    enabled: { master: true, birthday: true, workflow: true, canPlace: true },
    today: TODAY,
    ...over,
  };
}

// ── Compensation days on a chosen date (2026-11-28) ──

const PLACE_AMOUNTS = [0.25, 0.5, 0.75, 1];
const PLACE_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const PLACE_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
/** The window around 14 Oct 2026: 45 days back, 90 days ahead. */
export const PLACE_WINDOW = { from: "2026-08-30", to: "2027-01-12", backDays: 45, aheadDays: 90 };

/** The `source` block of the calendar (the balance as a whole, 1.00 available, by default). */
export const placementSource = (over: Partial<PlacementSource> = {}): PlacementSource => ({
  type: "balance",
  compType: "balance",
  compTypeLabel: "Compensation balance",
  title: "The compensation balance",
  workDate: null,
  claimId: null,
  overtimeRecordId: null,
  total: 1,
  placed: 0,
  left: 1,
  creditFixed: true,
  placesAtOnce: false,
  canPlace: true,
  refusal: null,
  refusalCode: null,
  ...over,
});

/** An open placement of the employee (the calendar's `placements`). */
export const placementItem = (id: number, over: Partial<PlacementItem> = {}): PlacementItem => ({
  id,
  date: "2026-10-08",
  shifts: 0.5,
  status: "pending",
  statusLabel: "Approved by the Department Head, waiting for HR",
  stage: "hr",
  hrStep: true,
  kind: "use_balance",
  compType: "sunday",
  compTypeLabel: "Sunday compensation",
  sourceClaimId: 3002,
  workDate: null,
  raisedByRole: "hr",
  requestedBy: "Meena",
  reason: "Family function",
  canWithdraw: true,
  ...over,
});

/**
 * The days of a month (YYYY-MM) as the calendar sends them, today being 14 Oct 2026, with `left` to place: Sundays and
 * 2 Oct (Gandhi Jayanti) off, 5 Oct absent, 6 Oct a half day (0.50 room), 7 Oct Casual Leave, every day of `placements`
 * taken, the other past days worked in full, today and the days to come free, the days outside the window refused.
 */
export function placementDays(month: string, left: number, placements: PlacementItem[] = []): PlacementDay[] {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const out: PlacementDay[] = [];
  for (let n = 1; n <= last; n++) {
    const date = `${month}-${String(n).padStart(2, "0")}`;
    const dow = new Date(Date.UTC(y, m - 1, n)).getUTCDay();
    const placed = placements
      .filter((p) => p.date === date)
      .map((p) => ({
        id: p.id,
        shifts: p.shifts,
        status: p.status,
        stage: p.stage,
        hrStep: p.hrStep,
        compType: p.compType,
        compTypeLabel: p.compTypeLabel,
      }));
    const day: PlacementDay = {
      date,
      weekday: PLACE_WEEKDAYS[dow],
      status: "none",
      label: "",
      selectable: false,
      room: 0,
      amounts: [],
      suggested: null,
      reason: null,
      earns: null,
      firstPunch: null,
      lastPunch: null,
      manual: false,
      placed,
    };
    const refuse = (status: string, label: string, reason: string) => Object.assign(day, { status, label, reason });
    const free = (status: string, label: string, room: number, extra: Partial<PlacementDay> = {}) =>
      Object.assign(day, { status, label, room, ...extra });
    if (dow === 0) refuse("off_day", "Sunday", "A Sunday is already a day off: choose a working day.");
    else if (date === "2026-10-02")
      refuse(
        "off_day",
        "Gandhi Jayanti",
        "Gandhi Jayanti is a company holiday, already a day off: choose a working day.",
      );
    else if (date < PLACE_WINDOW.from)
      refuse("out_of_window", "Too far back", "Compensation can be placed at most 45 days back: choose a later day.");
    else if (date > PLACE_WINDOW.to)
      refuse(
        "out_of_window",
        "Too far ahead",
        "Compensation can be placed at most 90 days ahead: choose an earlier day.",
      );
    else if (placed.length > 0)
      refuse(
        "placed",
        "Compensation placed",
        "Compensation is already placed on this day (waiting or approved): choose another day.",
      );
    else if (date === "2026-10-07")
      refuse("casual_leave", "Casual Leave", "Casual Leave is already asked for or approved on this day.");
    else if (date === "2026-10-05") free("absent", "Absent", 1, { earns: 0 });
    else if (date === "2026-10-06")
      free("half_shift", "Half Day", 0.5, {
        earns: 0.5,
        firstPunch: "09:00",
        lastPunch: "13:00",
        reason: "This day already earns 0.50 shift: at most 0.50 can be added.",
      });
    else if (date < TODAY)
      Object.assign(day, {
        status: "present",
        label: "Present",
        earns: 1,
        firstPunch: "09:00",
        lastPunch: "17:30",
        reason: "This day was worked in full: there is nothing to make up.",
      });
    else if (date === TODAY) free("today", "Today", 1);
    else free("future", "Still to come", 1);
    if (day.room > 0) {
      day.amounts = PLACE_AMOUNTS.filter((a) => a <= Math.min(day.room, left) + 1e-9);
      day.selectable = day.amounts.length > 0;
      day.suggested = day.selectable ? Math.max(...day.amounts) : null;
    }
    out.push(day);
  }
  return out;
}

const monthKey = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;

/** GET /api/compensation/placements/calendar for `source` and `month` (October 2026 by default). */
export function placementCalendar(
  source: PlacementSource = placementSource(),
  month = "2026-10",
  over: Partial<PlacementCalendar> = {},
): PlacementCalendar {
  const [y, m] = month.split("-").map(Number);
  const prev = m === 1 ? monthKey(y - 1, 12) : monthKey(y, m - 1);
  const next = m === 12 ? monthKey(y + 1, 1) : monthKey(y, m + 1);
  const placements = over.placements ?? [
    placementItem(77),
    placementItem(78, {
      date: "2026-10-09",
      shifts: 1,
      stage: "hod",
      statusLabel: "Waiting for the Department Head",
      compType: "balance",
      compTypeLabel: "Compensation balance",
      sourceClaimId: null,
      reason: null,
    }),
  ];
  return {
    employee: {
      employeeId: 21,
      employeeCode: "E21",
      employeeName: "Fara Khan",
      department: "Cutting",
      departmentId: 3,
      designation: null,
      branch: "Head Office",
      branchId: 2,
    },
    source,
    balance: { earned: 2, used: 0.5, pending: 0.5, available: 1, balance: 1.5 },
    window: PLACE_WINDOW,
    today: TODAY,
    month: {
      key: month,
      label: `${PLACE_MONTHS[m - 1]} ${y}`,
      first: `${month}-01`,
      last: `${month}-${new Date(Date.UTC(y, m, 0)).getUTCDate()}`,
      prev: prev >= PLACE_WINDOW.from.slice(0, 7) ? prev : null,
      next: next <= PLACE_WINDOW.to.slice(0, 7) ? next : null,
    },
    amounts: PLACE_AMOUNTS,
    days: placementDays(month, source.canPlace ? source.left : 0, placements),
    placements,
    approvalPath: "HR → HOD → HR",
    workflowOn: true,
    hodProblem: null,
    reasonMax: 500,
    ...over,
  };
}

// ── Reports ──

const rowOf = (type: ReportType, over: Partial<ReportRow>): ReportRow => ({
  type,
  employeeId: 11,
  employeeCode: "E11",
  employeeName: "Asha Kumar",
  department: "Sales",
  departmentId: 1,
  designation: "Executive",
  branch: "Head Office",
  branchId: 2,
  employmentType: "staff",
  date: TODAY,
  workDate: null,
  usedOn: null,
  time: null,
  firstPunch: null,
  lastPunch: null,
  minutes: null,
  minutesUsed: null,
  extraMinutes: null,
  allowanceMinutes: null,
  shifts: null,
  status: null,
  statusLabel: null,
  amount: null,
  amountEstimated: false,
  assignedBy: null,
  approvedBy: null,
  grantedOn: null,
  reason: null,
  detail: "",
  ...over,
});

const SECTION_ROWS: Record<ReportType, ReportRow[]> = {
  ot_allowance: [
    rowOf("ot_allowance", {
      date: "2026-10-13",
      workDate: "2026-10-13",
      lastPunch: "19:00",
      minutes: 30,
      extraMinutes: 90,
      allowanceMinutes: 30,
      usedOn: "2026-10-14",
      minutesUsed: 18,
      firstPunch: "09:48",
      status: "used",
      statusLabel: "Used",
      assignedBy: "Automatic",
      detail: "Worked until 19:00 (90 min past the shift end); 30 min allowed.",
    }),
    rowOf("ot_allowance", {
      employeeId: 12,
      employeeCode: "E12",
      employeeName: "Bala Raj",
      department: "Cutting",
      date: "2026-10-13",
      workDate: "2026-10-13",
      lastPunch: "19:30",
      minutes: 60,
      extraMinutes: 120,
      allowanceMinutes: 60,
      status: "pending",
      statusLabel: "Pending",
      assignedBy: "Automatic",
    }),
  ],
  ot_shift_relaxation: [
    rowOf("ot_shift_relaxation", {
      employeeId: 14,
      employeeCode: "E14",
      employeeName: "Dev Anand",
      department: "Cutting",
      date: TODAY,
      workDate: "2026-10-02",
      minutes: 220,
      extraMinutes: 220,
      shifts: 0.5,
      status: "applied",
      statusLabel: "Applied",
      assignedBy: "Meena",
      grantedOn: "2026-10-10",
      usedOn: TODAY,
      detail: "Relaxation (alternative day off) on 2026-10-14.",
    }),
  ],
  ot_shift_pay: [
    rowOf("ot_shift_pay", {
      employeeId: 13,
      employeeCode: "E13",
      employeeName: "Chitra Devi",
      date: TODAY,
      workDate: "2026-10-05",
      minutes: 240,
      extraMinutes: 240,
      shifts: 0.5,
      amount: 450,
      amountEstimated: true,
      status: "pending_payroll",
      statusLabel: "Waiting for payroll",
      assignedBy: "Meena",
      grantedOn: "2026-10-10",
    }),
  ],
  window_late_in: [
    rowOf("window_late_in", {
      date: TODAY,
      workDate: TODAY,
      usedOn: TODAY,
      time: "10:30",
      firstPunch: "10:15",
      lastPunch: "18:00",
      status: "used",
      statusLabel: "Used",
      assignedBy: "Meena",
      grantedOn: "2026-10-13",
      reason: "Heavy rain",
    }),
  ],
  window_early_out: [],
  holiday_work: [
    rowOf("holiday_work", {
      employeeId: 24,
      employeeCode: "E24",
      employeeName: "Indu Nair",
      department: "Sales",
      date: SUNDAY,
      workDate: SUNDAY,
      shifts: 1,
      status: "approved",
      statusLabel: "Approved",
      assignedBy: "Meena",
      approvedBy: "Suresh Raj",
      grantedOn: "2026-10-12",
      reason: "Dispatch rush",
      detail: "Added to the compensation balance.",
    }),
  ],
  birthday: [
    rowOf("birthday", {
      employeeId: 31,
      employeeCode: "E31",
      employeeName: "Mala Iyer",
      date: TODAY,
      workDate: TODAY,
      usedOn: TODAY,
      firstPunch: "10:40",
      lastPunch: "16:00",
      shifts: 1,
      status: "applied",
      statusLabel: "Applied",
      assignedBy: "Automatic",
      detail: "Paid birthday leave: present for the whole day, no attendance detection.",
    }),
  ],
};

const SUMMARIES: Record<ReportType, Record<string, number>> = {
  ot_allowance: { earned: 2, earnedMinutes: 90, used: 1, usedMinutes: 18, notUsed: 0, pending: 1, employees: 2 },
  ot_shift_relaxation: { records: 1, shifts: 0.5, applied: 1, scheduled: 0, notApplied: 0, employees: 1 },
  ot_shift_pay: {
    records: 1,
    shifts: 0.5,
    amount: 0,
    estimatedAmount: 450,
    inPayroll: 0,
    pendingPayroll: 1,
    employees: 1,
  },
  window_late_in: { announcements: 1, staffCovered: 214, used: 1, employees: 1 },
  window_early_out: { announcements: 0, staffCovered: 0, used: 0, employees: 0 },
  holiday_work: {
    claims: 1,
    pending: 0,
    approved: 1,
    rejected: 0,
    approvedShifts: 1,
    pendingShifts: 0,
    redeemedShifts: 0.5,
    employees: 1,
  },
  birthday: { birthdays: 1, applied: 1, pending: 0, notApplied: 0, shifts: 1, employees: 1 },
};

const REDEMPTION = rowOf("holiday_work", {
  employeeId: 21,
  employeeCode: "E21",
  employeeName: "Fara Khan",
  department: "Cutting",
  date: "2026-10-12",
  usedOn: "2026-10-12",
  shifts: 0.5,
  status: "redeemed",
  statusLabel: "Redeemed",
  assignedBy: "Meena",
  grantedOn: "2026-10-11",
  detail: "Redeemed on 2026-10-12",
});

const ROW_KEYS = Object.keys(rowOf("birthday", {}));

/** What GET /api/compensation/reports answers for these query parameters (types, period, date, filters). */
export function reportOf(qs: URLSearchParams, switchedOff: ReportType[] = []): CompensationReport {
  const period = (qs.get("period") ?? "today") as ReportPeriod;
  const date = qs.get("date") ?? TODAY;
  const wanted = qs.get("type");
  const types = wanted ? REPORT_TYPES.filter((t) => wanted.split(",").includes(t)) : REPORT_TYPES;
  const range =
    period === "today"
      ? { from: date, to: date }
      : period === "week"
        ? { from: "2026-10-12", to: "2026-10-18" }
        : { from: "2026-10-01", to: "2026-10-31" };
  const sections: ReportSection[] = types.map((type) => ({
    type,
    label: type,
    enabled: !switchedOff.includes(type),
    summary: SUMMARIES[type],
    rows: SECTION_ROWS[type],
    ...(type === "holiday_work" ? { redemptions: [REDEMPTION] } : {}),
  }));
  const everyone = new Set(sections.flatMap((s) => s.rows.map((r) => r.employeeId)));
  return {
    period,
    date,
    ...range,
    filters: {
      departmentId: qs.get("departmentId") ? Number(qs.get("departmentId")) : null,
      branchId: qs.get("branchId") ? Number(qs.get("branchId")) : null,
    },
    types,
    rowKeys: ROW_KEYS,
    totals: { rows: sections.reduce((n, s) => n + s.rows.length, 0), employees: everyone.size },
    sections,
  };
}

/** A report with every section empty (a quiet day). */
export function emptyReport(qs: URLSearchParams): CompensationReport {
  const full = reportOf(qs);
  return {
    ...full,
    totals: { rows: 0, employees: 0 },
    sections: full.sections.map((s) => ({
      ...s,
      summary: Object.fromEntries(Object.keys(s.summary).map((k) => [k, 0])),
      rows: [],
      ...(s.type === "holiday_work" ? { redemptions: [] } : {}),
    })),
  };
}

export const DEPARTMENTS = [
  { id: 1, name: "Sales" },
  { id: 3, name: "Cutting" },
];
export const BRANCHES = [
  { id: 2, name: "Head Office" },
  { id: 5, name: "Unit 2" },
];
export const CTC_ROWS = [
  {
    employeeId: 11,
    employeeCode: "E11",
    employeeName: "Asha Kumar",
    department: "Sales",
    designation: "Executive",
    branch: "Head Office",
    employmentType: "staff",
    firstPortion: 12000,
    secondPortion: 12000,
    splitRecorded: false,
    employerPf: 1440,
    employerEsi: 0,
    grossMonthly: 24000,
    annualCtc: 305280,
    basic: 6000,
    da: 3000,
    retainingAllowance: 3000,
    otherAllowance: 2000,
    petrolAllowance: 1000,
    hra: 4000,
    specialAllowance: 3000,
    ca: 2000,
  },
];
