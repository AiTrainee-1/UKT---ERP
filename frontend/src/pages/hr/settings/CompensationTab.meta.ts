import type { SettingMeta } from "./kit/catalog";

/** Section headings, so the blocks and this list cannot drift apart. */
export const COMPENSATION_SECTIONS = {
  claims: "How compensation is claimed",
  expiry: "Claim window & expiry",
  type1: "OT Detection - Type 1: next-day late-in allowance",
  type2: "OT Detection - Type 2: shift-based compensation",
  windows: "Compensation Leave - A. Company-announced late-in / early-out",
  holidayWork: "Compensation Leave - B. Work on Sundays and company holidays",
  birthday: "Compensation Leave - C. Birthday",
} as const;

const S = COMPENSATION_SECTIONS;

/** Every setting block on the Compensation tab: its anchor id, its section and the words the block shows. */
const BLOCKS: Omit<SettingMeta, "tab">[] = [
  {
    id: "claims-workflow",
    section: S.claims,
    title: "The claim workflow",
    purpose:
      "Every compensation follows the same steps: the system detects it from attendance, the employee (in the apps) or HR claims it, the employee's Department Head approves, an approved credit goes to the compensation balance, and the employee uses the balance on another working day (the Department Head approves that too).",
    keywords: [
      "claim",
      "workflow",
      "hod",
      "department head",
      "approval",
      "balance",
      "use balance",
      "employee app",
      "detect",
    ],
  },
  {
    id: "claims-from",
    section: S.claims,
    title: "Claims apply from",
    purpose:
      "The day the claim workflow started. From it, Type 1 allowances, Type 2 credits and birthday credits are given only after an approved claim, and staff OT is counted in quarters of the shift. Days before it keep the old rules, even when worked out again.",
    keywords: ["claims from", "effective date", "start date", "old rules", "history", "claim"],
  },
  // ── Claim window & expiry (owner brief 2026-12-01) ──
  {
    id: "expiry-enabled",
    section: S.expiry,
    title: "Automatic expiry",
    purpose:
      "When on, compensation can be requested and used only inside its claim window. What is not requested by the end of its window expires automatically every night; a credit in the balance is taken out with an 'Expired' entry.",
    keywords: ["expiry", "expire", "expired", "lapse", "claim window", "deadline", "use by", "switch"],
  },
  {
    id: "expiry-validity",
    section: S.expiry,
    title: "Claim validity period",
    purpose:
      "How long compensation can be claimed after the day it was earned: by the claim deadline after the month it was earned (the owner's rule), or within a number of days after that day. Either way it is used on a day of the earned month.",
    keywords: ["validity", "valid", "period", "month", "days", "window", "use by", "deadline", "expiry"],
  },
  {
    id: "expiry-claim-until",
    section: S.expiry,
    title: "Claim deadline",
    purpose:
      "Compensation earned in a month can be requested until this day of the next month (8 by default: the 8th), and it is used on a day of the month it was earned. 0 = it must be requested by the end of the month it was earned in. After the deadline it expires.",
    keywords: ["claim deadline", "claim by", "deadline", "8th", "next month", "request until", "expiry", "0"],
  },
  {
    id: "expiry-carry",
    section: S.expiry,
    title: "Month-end carry-forward",
    purpose:
      "With the month rule, compensation is used on a day of the month it was earned. When on, something earned on one of the last days of a month can also be used on the first days of the next month. Off by default.",
    keywords: ["carry forward", "month end", "month-end", "grace", "next month", "29", "30", "31", "expiry"],
  },
  {
    id: "expiry-carry-from",
    section: S.expiry,
    title: "Month-end = earned on or after day",
    purpose:
      "The day of the month from which an earning counts as a month-end one and carries into the next month. With 29, something earned on the 29th, 30th or 31st carries forward; a February without that day never does.",
    keywords: ["month end", "day", "29", "carry forward", "from day", "expiry"],
  },
  {
    id: "expiry-carry-until",
    section: S.expiry,
    title: "Usable until day of the next month",
    purpose:
      "With the carry-forward on, how far into the next month a month-end earning can be used: up to and including this day. With 2, compensation earned on 30 Nov can also be used on 1 and 2 Dec.",
    keywords: ["carry forward", "next month", "until", "2nd", "grace", "deadline", "expiry"],
  },
  {
    id: "expiry-use-day",
    section: S.expiry,
    title: "The day it is used on must be inside the window too",
    purpose:
      "When on, the day the compensation is used on (the late day an OT allowance covers, the day an OT shift, Sunday or holiday credit is placed on, the day off taken from the balance) must also fall inside its window. Off: only the request date is checked.",
    keywords: ["used day", "use day", "placed", "day off", "calendar", "window", "expiry"],
  },
  {
    id: "expiry-pending",
    section: S.expiry,
    title: "Requests sent in time stay valid until decided",
    purpose:
      "When on, a request sent inside the window and still waiting for the Department Head or HR when the window ends stays valid; it can still be approved afterwards (a rejection then returns nothing). Off: the nightly job cancels it, with a note.",
    keywords: ["pending", "waiting", "request", "hod", "approval", "after window", "cancel", "expiry"],
  },
  {
    id: "expiry-types",
    section: S.expiry,
    title: "Applies to",
    purpose:
      "The kinds of compensation that expire: OT allowance (Type 1), OT shift (Type 2), Sunday / holiday work, and every credit in the compensation balance (each by its own earned day). Birthday Compensation follows the same request deadline (the claim-until day of the next month); its days stay in the birthday month.",
    keywords: [
      "type 1",
      "type 2",
      "ot allowance",
      "ot shift",
      "sunday",
      "holiday",
      "balance",
      "credit",
      "kinds",
      "expiry",
    ],
  },
  {
    id: "expiry-applies-from",
    section: S.expiry,
    title: "Applies to compensation earned from",
    purpose:
      "Only compensation earned on or after this date can expire; anything earned before it never does. Leave it empty to apply the rule to everything, whenever it was earned.",
    keywords: ["applies from", "earned from", "start date", "old compensation", "history", "expiry"],
  },
  {
    id: "allowance-enabled",
    section: S.type1,
    title: "Type 1: next-day late-in allowance",
    purpose:
      "When on, a staff member who works extra time after the shift end earns extra minutes for the first punch of the next working day, taken from the table below. It is never paid. From the claims date it is given only after a claim (by the employee or HR) that the Department Head approves; before that date it was automatic.",
    keywords: [
      "ot",
      "overtime",
      "allowance",
      "late in",
      "next day",
      "claim",
      "hod",
      "type 1",
      "compensation",
      "switch",
    ],
  },
  {
    id: "allowance-effective-from",
    section: S.type1,
    title: "Type 1 applies from",
    purpose:
      "The first day the allowance is used. Days before this date are never changed, so a month that is already paid is not judged again. Whenever you switch Type 1 on it starts today, unless you pick another date.",
    keywords: ["effective", "from", "start date", "allowance", "type 1", "retroactive"],
  },
  {
    id: "allowance-rules",
    section: S.type1,
    title: "Allowance table: extra work and the minutes it earns",
    purpose:
      "One row for each amount of extra work after the shift end. A day gets the allowance of the row with the most extra work it reaches. Edit a row, switch it off, add a row or remove one.",
    keywords: ["allowance", "minutes", "hours", "1 hour", "2 hours", "rows", "rules", "type 1", "extra work", "ot"],
  },
  {
    id: "shift-enabled",
    section: S.type2,
    title: "Type 2: shift-based compensation",
    purpose:
      "When on, a staff member who works past the shift end is listed on Compensation, OT Detection, with a credit of 0.25, 0.50, 0.75 or 1 shift: under the quarters rule from a quarter of their own shift, otherwise (and before the claims date) from more than the threshold. It is not automatic: the employee picks the day in the apps, or HR uses Choose date (never without a date); the Department Head, then HR, approve it and the day off is applied on the chosen day (a day of the month it was earned, requested by the 8th of the next month), or HR pays it while Payment is on. One day is paid or given, never both.",
    keywords: ["ot", "overtime", "type 2", "shift", "quarter", "half", "claim", "compensation", "switch", "detection"],
  },
  {
    id: "shift-threshold",
    section: S.type2,
    title: "Type 2 starts after",
    purpose:
      "How many minutes after the shift end a day needs to reach to be listed for Type 2: more than this. Up to it only the Type 1 allowance applies. 150 minutes is 2 hours 30. It decides days before the claims date and days while the quarters rule is off; under the quarters rule a quarter of the employee's shift decides instead.",
    keywords: ["threshold", "minutes", "150", "2 hours 30", "type 2", "ot", "overtime"],
  },
  {
    id: "shift-quarter-rule",
    section: S.type2,
    title: "Count the credit in quarters of the shift",
    purpose:
      "When on, a Type 2 day's credit is its overtime divided by the employee's own working shift (shift end minus start minus lunch), rounded down to a quarter and at most 1.00. Below a quarter there is no Type 2 credit. Off: the last punch-out table below suggests the shifts.",
    keywords: ["quarter", "quarters", "0.25", "0.50", "0.75", "1.00", "shift length", "credit", "type 2", "ot", "rule"],
  },
  {
    id: "shift-relaxation",
    section: S.type2,
    title: "Give as Relaxation (an alternative day)",
    purpose:
      "Lets HR give a Type 2 day from before the claims date as an alternative day: on a date of the same month the attendance is topped up by the assigned shifts (never above one whole shift) and marked Compensation. From the claims date an approved claim credits the balance instead.",
    keywords: ["relaxation", "alternative day", "day off", "type 2", "compensation", "switch"],
  },
  {
    id: "shift-pay",
    section: S.type2,
    title: "Give as Payment",
    purpose:
      "Lets HR give a Type 2 day as money: the shifts times one day's pay are added to that month's payslip. Payment applies to Type 2 only; Type 1 is never paid.",
    keywords: ["payment", "pay", "money", "payslip", "salary", "type 2", "overtime pay", "switch"],
  },
  {
    id: "shift-ladder",
    section: S.type2,
    title: "Type 2 table: last punch-out and the shifts it earns",
    purpose:
      "Rows in time order. The shifts come from the first row whose time is later than the day's last punch-out; the last row can have no limit. Write a time after midnight with 'next day'. Used for days before the claims date, and from it only while the quarters rule is off.",
    keywords: [
      "ladder",
      "clock",
      "time",
      "9 pm",
      "midnight",
      "0.25",
      "0.50",
      "0.75",
      "1 shift",
      "rows",
      "rules",
      "type 2",
    ],
  },
  {
    id: "windows-enabled",
    section: S.windows,
    title: "A. Company-announced late-in / early-out",
    purpose:
      "When on, HR can announce a date, Late-in or Early-out, a time and a reason on the Compensation page. On that date all staff may arrive or leave by that time: their own shift start or end and grace do not apply, and no late-in or early-out is detected for it.",
    keywords: [
      "announce",
      "announcement",
      "late in",
      "early out",
      "festival",
      "all staff",
      "compensation leave",
      "switch",
    ],
  },
  {
    id: "holiday-work-enabled",
    section: S.holidayWork,
    title: "B. Work on Sundays and company holidays",
    purpose:
      "When on, staff who worked on a Sunday, a declared holiday or an off Saturday get compensation at the system value of the day: the shifts the attendance gives it from the punches, in quarters, at most 1.00 shift (less than a quarter gives nothing). The employee (in the apps, Claims → OT shift (Type 2)) or HR claims only that value, and it counts only once the Department Head, then HR approve it. It is used on a day of the month it was earned in and requested by the 8th of the next month.",
    keywords: [
      "sunday",
      "holiday",
      "work on holiday",
      "hod",
      "approval",
      "balance",
      "alternative day",
      "compensation leave",
      "switch",
    ],
  },
  {
    id: "birthday-enabled",
    section: S.birthday,
    title: "C. Birthday leave",
    purpose:
      "When on, the birthday (from the date of birth on the employee record) is a normal working day, judged from attendance. Absent or on approved leave that day: paid Birthday leave (1.00 shift), no leave balance used. Present or half day: 1.00 day of Birthday Compensation, placed by the employee or HR on working days of the birthday month (a full day or two halves) and approved by the Department Head, then HR; it must be requested by the 8th of the next month, after which it lapses.",
    keywords: ["birthday", "date of birth", "dob", "paid leave", "claim", "credit", "compensation leave", "switch"],
  },
  {
    id: "birthday-effective-from",
    section: S.birthday,
    title: "Birthday leave applies from",
    purpose:
      "The first day birthday leave is given. Birthdays before this date are never changed, so a month that is already paid keeps its pay. Whenever you switch it on it starts today, unless you pick another date.",
    keywords: ["effective", "from", "start date", "birthday", "retroactive"],
  },
];

/** Every setting on the Compensation tab, for the page's search (see kit/catalog.ts). */
export const COMPENSATION_SETTINGS: SettingMeta[] = BLOCKS.map((b) => ({ ...b, tab: "compensation" }));

/** The title and purpose a block shows (the same words the search finds). */
export function compensationText(id: string): { title: string; purpose: string } {
  const block = BLOCKS.find((b) => b.id === id);
  if (!block) throw new Error(`No Compensation setting "${id}"`);
  return { title: block.title, purpose: block.purpose };
}
