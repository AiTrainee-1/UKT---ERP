import { Link } from "wouter";
import { ArrowUpRight, Cake, CalendarClock, Megaphone } from "lucide-react";
import { SettingBlock, SettingsSection } from "../kit/SettingBlock";
import { ToggleField } from "../kit/Field";
import { COMPENSATION_SECTIONS, compensationText } from "../CompensationTab.meta";
import { prettyDate } from "./form";
import { FromDate, masterOffNote, notes, type SectionProps } from "./ui";
import { leavePath } from "@/pages/hr/compensation/routes";

const block = (id: string) => ({ id, ...compensationText(id) });

/** Compensation Leave - A: the dates HR announces for late-in or early-out for everybody. */
export function WindowsSection({ draft, patch, readOnly, masterOn }: SectionProps) {
  return (
    <SettingsSection
      id="compensation-leave-a"
      icon={Megaphone}
      title={COMPENSATION_SECTIONS.windows}
      purpose="For a day the company announces (a festival, an event, bad weather): HR gives the date, whether it is a late-in or an early-out, the time and a reason. Staff only."
      usedBy={[
        { label: "Compensation", to: leavePath("announcements") },
        { label: "Staff Attendance", to: "/hr/attendance/staff" },
        { label: "Employee apps" },
      ]}
      testId="compensation-leave-a"
    >
      <SettingBlock
        {...block("windows-enabled")}
        labelFor="compensation-windows-switch"
        defaultText="Off"
        affects={[
          {
            where: "Compensation - Compensation Leave",
            what: "the announcement form (date, Late-in or Early-out, time, reason) is offered only while this is on",
            to: leavePath("announcements"),
          },
          {
            where: "Staff Attendance",
            what: "on that date all staff may arrive or leave by the announced time: their own shift start or end and grace do not apply, and no late-in or early-out is detected for it",
            to: "/hr/attendance/staff",
          },
          { where: "Employee apps", what: "the day shows the announcement and the Compensation marker" },
        ]}
        note={notes(
          "An announcement is for one date, so it only ever acts on that date; days before it are never changed. Only a future announcement can be deleted.",
          masterOffNote(masterOn),
        )}
      >
        <ToggleField
          id="compensation-windows-switch"
          checked={draft.windowsEnabled}
          onChange={(v) => patch({ windowsEnabled: v })}
          onLabel="HR can announce late-in / early-out days"
          offLabel="Announcements are not offered"
          disabled={readOnly}
        >
          Switching this off stops new announcements; the ones already made are kept.
        </ToggleField>
      </SettingBlock>
    </SettingsSection>
  );
}

/**
 * Compensation Leave - B: compensation for work on Sundays, declared holidays and off Saturdays (owner 2026-12-02): the
 * system values the day from the punches, it is claimed at that value only, and the Department Head THEN HR approve it.
 */
export function HolidayWorkSection({ draft, patch, readOnly, masterOn }: SectionProps) {
  return (
    <SettingsSection
      id="compensation-leave-b"
      icon={CalendarClock}
      title={COMPENSATION_SECTIONS.holidayWork}
      purpose="Compensation for a Sunday, a declared holiday or an off Saturday worked. The system values the day from the punches (the shifts the attendance gives it, in quarters, at most 1.00 shift; less than a quarter gives nothing) and only that value can be claimed: by the employee in the apps (Claims → OT shift (Type 2)) or by HR. The Department Head, then HR approve it. It is used on a day of the month it was earned in and requested by the 8th of the next month. Staff only."
      usedBy={[
        { label: "Compensation", to: leavePath("holiday-work") },
        { label: "Approvals" },
        { label: "Employee apps" },
      ]}
      testId="compensation-leave-b"
    >
      <SettingBlock
        {...block("holiday-work-enabled")}
        labelFor="compensation-holiday-work-switch"
        defaultText="Off"
        affects={[
          {
            where: "Compensation - Compensation Leave",
            what: "the employee or HR can claim a Sunday, holiday or off Saturday worked (at its system value) only while this is on",
            to: leavePath("holiday-work"),
          },
          {
            where: "Approvals",
            what: "the request goes to the employee's Department Head, then HR; nothing is given until both approve",
          },
          { where: "Employee apps", what: "the compensation balance and the request show on the Compensation page" },
        ]}
        note={notes(
          <>
            Who approves, and in what order, is set in{" "}
            <Link
              href="/hr/user-management?tab=approvals"
              className="inline-flex items-center gap-0.5 font-semibold underline"
              data-testid="link-approval-workflow"
            >
              User Management - Approval Workflow Control
              <ArrowUpRight size={11} />
            </Link>
            . It is not set here.
          </>,
          masterOffNote(masterOn),
        )}
      >
        <ToggleField
          id="compensation-holiday-work-switch"
          checked={draft.holidayWorkEnabled}
          onChange={(v) => patch({ holidayWorkEnabled: v })}
          onLabel="Sunday and holiday work can be claimed"
          offLabel="Sunday and holiday work is not offered"
          disabled={readOnly}
        >
          The employee or HR claims it at the system value; it counts only after the Department Head, then HR approve
          it.
        </ToggleField>
      </SettingBlock>
    </SettingsSection>
  );
}

/**
 * Compensation Leave - C: the birthday, judged from attendance (from the claims date): absent or on leave = paid Birthday
 * leave; present or half a day = 1.00 day of Birthday Compensation placed on working days of the birthday month (the
 * Department Head, then HR), requested by the 8th of the next month, then it lapses. Before the claims date it was automatic.
 */
export function BirthdaySection({ draft, patch, readOnly, masterOn, validation, today, claimsFrom }: SectionProps) {
  const fromText = claimsFrom ? prettyDate(claimsFrom) : "the claims date";
  return (
    <SettingsSection
      id="compensation-leave-c"
      icon={Cake}
      title={COMPENSATION_SECTIONS.birthday}
      purpose="The birthday is a normal working day, worked out from the date of birth on the employee record and judged from attendance: never given without checking it. Staff only; HR sees each employee's outcome on the Compensation page."
      usedBy={[
        { label: "Compensation", to: leavePath("birthdays") },
        { label: "Staff Attendance", to: "/hr/attendance/staff" },
        { label: "Staff Payroll", to: "/hr/payroll" },
        { label: "Employee apps" },
      ]}
      testId="compensation-leave-c"
    >
      <SettingBlock
        {...block("birthday-enabled")}
        labelFor="compensation-birthday-switch"
        defaultText="Off"
        affects={[
          {
            where: "Staff Attendance",
            what: "absent (no punch) or on approved leave, casual leave included, on the birthday: the day becomes paid Birthday leave (1.00 shift) without using any leave balance",
            to: "/hr/attendance/staff",
          },
          { where: "Staff Payroll", what: "the Birthday leave day is paid as a full working day", to: "/hr/payroll" },
          {
            where: "Compensation - Compensation Leave",
            what: "shows each employee's outcome: paid leave, compensation to place, placed and waiting, approved, lapsed",
            to: leavePath("birthdays"),
          },
          {
            where: "Approvals",
            what: "present or half day on the birthday: 1.00 day of Birthday Compensation, placed by the employee or HR on working days of the birthday month (a full day or two halves), approved by the Department Head, then HR; requested by the 8th of the next month, after which it lapses",
          },
          {
            where: "Employee apps",
            what: "the calendar shows the Birthday leave; My Compensation offers the Birthday Compensation days to place",
          },
        ]}
        note={notes(
          "A birthday on a Sunday, a company holiday or an off Saturday gives nothing (working that day is ordinary holiday work). A birthday on 29 February counts on 28 February in other years. An employee with no date of birth gets nothing.",
          `This applies from ${fromText}, and to every birthday from 1 Oct 2026 whatever this date says; birthdays before both kept the old automatic paid day.`,
          masterOffNote(masterOn),
        )}
      >
        <ToggleField
          id="compensation-birthday-switch"
          checked={draft.birthdayEnabled}
          onChange={(v) => patch({ birthdayEnabled: v })}
          onLabel="Birthday leave is given"
          offLabel="Birthday leave is not given"
          disabled={readOnly}
        >
          Judged from attendance: paid leave when absent or on leave, 1.00 day of Birthday Compensation to place in the
          birthday month when present. Staff only.
        </ToggleField>
      </SettingBlock>

      <SettingBlock
        {...block("birthday-effective-from")}
        labelFor="compensation-birthday-from"
        defaultText="Today, whenever birthday leave is switched on"
        affects={[
          {
            where: "Staff Attendance",
            what: "birthdays before this date are judged exactly as before, even when their month is opened or generated again",
            to: "/hr/attendance/staff",
          },
          {
            where: "Staff Payroll",
            what: "payslips already generated are never rewritten by this switch",
            to: "/hr/payroll",
          },
        ]}
      >
        <FromDate
          id="compensation-birthday-from"
          testId="birthday-from"
          value={draft.birthdayFrom}
          onChange={(v) => patch({ birthdayFrom: v })}
          error={validation.birthdayFrom}
          today={today}
          readOnly={readOnly}
          blankText="Not set yet: switching birthday leave on sets it to today."
        />
      </SettingBlock>
    </SettingsSection>
  );
}
