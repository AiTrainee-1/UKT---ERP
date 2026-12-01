"""Working Days Breakdown (owner 2026-11-30): Total Working Days = Days Worked + Holidays + Absent / Leave.

Sundays and off Saturdays are not working days, company holidays are; a Half Day is half worked, half absent; the
current month counts the days so far (an In-progress today is left out). Run via:
    DB_NAME=uktex_lead python manage.py test api.tests_attendance_breakdown
"""

from datetime import date, datetime, time, timedelta
from decimal import Decimal
from types import SimpleNamespace

from django.test import TestCase

from .attendance_breakdown import working_days_breakdown
from .attendance_final import _holiday_dates_for_month
from .clock import FACTORY_TZ
from .jwt_utils import sign_token
from .models import (
    BirthdayCompensationUse,
    CasualLeaveRequest,
    Employee,
    EmployeeShiftAssignment,
    Holiday,
    ShiftTemplate,
)

# November 2026: 1 Nov is a Sunday; Sundays 1, 8, 15, 22, 29
FIRST = date(2026, 11, 1)


def rec(d, status, punched=True, source="auto", kind=None, provisional_until=None):
    return SimpleNamespace(
        date=d,
        status=status,
        source=source,
        first_punch=time(9, 0) if punched else None,
        total_punches=2 if punched else 0,
        compensation_kind=kind,
        provisional_until=provisional_until,
    )


class BreakdownTests(TestCase):
    def setUp(self):
        _holiday_dates_for_month.cache_clear()
        self.shift = ShiftTemplate.objects.create(
            name="BD Shift", shift_type="staff", start_time=time(9, 0), end_time=time(18, 0), grace_period_minutes=10
        )
        self.emp = Employee.objects.create(
            employee_code="BD1", first_name="Bd", last_name="One", employment_type="staff", status="active"
        )
        EmployeeShiftAssignment.objects.create(employee=self.emp, shift=self.shift, effective_from=date(2026, 1, 1))

    def tearDown(self):
        _holiday_dates_for_month.cache_clear()

    def month(self, records, today):
        return working_days_breakdown(self.emp, 2026, 11, records, today=today)

    def test_a_whole_past_month_adds_up(self):
        Holiday.objects.create(name="Festival", date=date(2026, 11, 10))
        _holiday_dates_for_month.cache_clear()
        records = []
        d = FIRST
        while d.month == 11:
            if d.weekday() != 6 and d != date(2026, 11, 10):
                records.append(rec(d, "present"))
            d += timedelta(days=1)
        # one absent, one half day, one unpaid leave
        records = [r for r in records if r.date not in (date(2026, 11, 2), date(2026, 11, 3), date(2026, 11, 4))]
        records += [
            rec(date(2026, 11, 2), "absent", punched=False),
            rec(date(2026, 11, 3), "half_shift"),
            rec(date(2026, 11, 4), "on_leave", punched=False),
        ]
        b = self.month(records, today=date(2026, 12, 5))
        # 30 days - 5 Sundays = 25 working days, the 10 Nov holiday included
        self.assertEqual(b["totalWorkingDays"], 25)
        self.assertEqual(b["holidays"], 1)
        self.assertEqual(b["daysWorked"], 21.5)  # 21 full days + one half
        self.assertEqual(b["absentLeave"], 2.5)  # absent 1 + the half day's other half 0.5 + unpaid leave 1
        self.assertEqual(b["totalWorkingDays"], b["daysWorked"] + b["holidays"] + b["absentLeave"])
        self.assertEqual(b["parts"], {"fullDays": 21, "halfDays": 1, "absent": 1.5, "unpaidLeave": 1, "paidLeave": 0})
        self.assertEqual((b["remainingWorkingDays"], b["isCurrentMonth"], b["to"]), (0, False, "2026-11-30"))

    def test_days_so_far_leave_out_an_in_progress_today(self):
        today = date(2026, 11, 4)  # Wednesday
        running = datetime(2026, 11, 4, 19, 11, tzinfo=FACTORY_TZ) + timedelta(days=365)  # still running
        records = [
            rec(date(2026, 11, 2), "present"),
            rec(date(2026, 11, 3), "present"),
            rec(today, "present", provisional_until=running),
        ]
        b = self.month(records, today=today)
        self.assertEqual((b["totalWorkingDays"], b["daysWorked"], b["inProgressToday"]), (2, 2, True))
        # 4..30 Nov working days: 27 days - 4 Sundays (8, 15, 22, 29) = 23, today included
        self.assertEqual(b["remainingWorkingDays"], 23)

    def test_a_worked_sunday_is_extra_and_paid_leave_joins_absent_leave(self):
        CasualLeaveRequest.objects.create(
            employee=self.emp, date=date(2026, 11, 3), status="approved", portion="full", reason="x"
        )
        BirthdayCompensationUse.objects.create(
            employee=self.emp,
            birthday=date(2026, 11, 2),
            use_date=date(2026, 11, 5),
            portion="second_half",
            days=Decimal("0.50"),
            status="approved",
        )
        records = [
            rec(date(2026, 11, 1), "present"),  # Sunday worked
            rec(date(2026, 11, 2), "present", punched=False, kind="birthday"),  # paid birthday leave
            rec(date(2026, 11, 3), "present", punched=False, source="manual"),  # the full-day CL's paid day
            rec(date(2026, 11, 4), "present"),
            rec(date(2026, 11, 5), "present"),  # morning worked + the birthday compensation half
        ]
        b = self.month(records, today=date(2026, 11, 5))
        self.assertEqual(b["extraDaysWorked"], 1)
        self.assertEqual(b["weeklyOffs"], 1)
        self.assertEqual((b["totalWorkingDays"], b["daysWorked"], b["absentLeave"]), (4, 1.5, 2.5))
        self.assertEqual(b["parts"]["paidLeave"], 2.5)

    def test_an_off_saturday_is_not_a_working_day(self):
        EmployeeShiftAssignment.objects.filter(employee=self.emp).update(saturday_off=True)
        records = [rec(date(2026, 11, 6), "present"), rec(date(2026, 11, 7), "holiday", punched=False)]
        b = self.month(records, today=date(2026, 11, 7))
        # 2..7 Nov: Mon-Fri working (5), Saturday off
        self.assertEqual((b["totalWorkingDays"], b["weeklyOffs"]), (5, 2))

    def test_a_month_to_come_is_empty(self):
        b = working_days_breakdown(self.emp, 2026, 12, [], today=date(2026, 11, 30))
        self.assertEqual((b["totalWorkingDays"], b["daysWorked"], b["to"], b["remainingWorkingDays"]), (0, 0, None, 0))

    def test_the_dashboard_sends_it(self):
        token = sign_token({"role": "employee", "employeeId": self.emp.id})
        r = self.client.get("/api/dashboard/employee-summary", HTTP_AUTHORIZATION=f"Bearer {token}")
        self.assertEqual(r.status_code, 200, r.content[:300])
        b = r.json()["breakdown"]
        self.assertEqual(b["totalWorkingDays"], b["daysWorked"] + b["holidays"] + b["absentLeave"])
