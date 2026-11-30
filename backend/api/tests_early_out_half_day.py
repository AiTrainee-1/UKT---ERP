"""Early exit = Half Day (owner 2026-11-30): a staff day whose last punch is before 16:30 (and before the day's effective
end) is a Half Day (0.50 shift) INSTEAD of a Penalty Early Out (0.75); leaving at / after 16:30 but still more than the
penalty minutes early keeps the 0.25 Penalty Early Out. Company-wide setting early_out_half_day_before (empty = off).

Run via: python manage.py test api.tests_early_out_half_day
"""

from datetime import date, time
from decimal import Decimal
from types import SimpleNamespace

from django.test import TestCase

from .attendance_final import compute_day_record, early_out_half_day_check, late_pool_summary
from .models import Branch, EmployeePermission, HRUser, PayrollSettings, Role
from .payroll_views import _generate_staff_payroll
from .tests_penalty_early_out import DAY, EngineBase, _admin, _bearer, secs


class RuleTests(TestCase):
    """early_out_half_day_check alone: shift 09:00-19:00, grace 10, cut-off 16:30."""

    shift = SimpleNamespace(start_time=time(9, 0), end_time=time(19, 0), grace_period_minutes=10)

    def settings(self, cutoff=time(16, 30)):
        return SimpleNamespace(early_out_half_day_before=cutoff)

    def test_before_the_cutoff_is_a_half_day(self):
        is_half, minutes, why = early_out_half_day_check(secs(14, 30) + 51, self.shift, self.settings())
        self.assertEqual((is_half, minutes), (True, 270))
        self.assertIn("before 16:30", why)
        self.assertIn("270 min before the shift end 19:00", why)

    def test_a_punch_counts_as_its_own_minute(self):
        self.assertTrue(early_out_half_day_check(secs(16, 29) + 59, self.shift, self.settings())[0])
        self.assertEqual(early_out_half_day_check(secs(16, 30), self.shift, self.settings()), (False, 0, None))
        self.assertEqual(early_out_half_day_check(secs(16, 30) + 10, self.shift, self.settings()), (False, 0, None))

    def test_empty_time_switches_it_off(self):
        self.assertEqual(early_out_half_day_check(secs(15, 0), self.shift, self.settings(None)), (False, 0, None))

    def test_never_at_or_after_the_effective_end(self):
        short = SimpleNamespace(start_time=time(9, 0), end_time=time(16, 0), grace_period_minutes=0)
        self.assertEqual(early_out_half_day_check(secs(16, 0), short, self.settings()), (False, 0, None))
        self.assertEqual(early_out_half_day_check(secs(16, 20), short, self.settings()), (False, 0, None))
        self.assertEqual(early_out_half_day_check(secs(15, 50), short, self.settings())[:2], (True, 10))

    def test_an_announced_early_out_is_its_own_end(self):
        # the effective shift of an announced 16:00 early-out ends at 16:00 + grace; the announced time has no grace
        announced = SimpleNamespace(start_time=time(9, 0), end_time=time(16, 10), grace_period_minutes=10)
        self.assertEqual(
            early_out_half_day_check(secs(16, 0), announced, self.settings(), window_early=time(16, 0)),
            (False, 0, None),
        )
        is_half, minutes, why = early_out_half_day_check(
            secs(15, 0), announced, self.settings(), window_early=time(16, 0)
        )
        self.assertEqual((is_half, minutes), (True, 60))
        self.assertIn("company-announced early-out 16:00", why)

    def test_a_shift_past_midnight_is_never_judged(self):
        night = SimpleNamespace(start_time=time(22, 0), end_time=time(6, 0), grace_period_minutes=10)
        self.assertEqual(early_out_half_day_check(secs(3, 0), night, self.settings()), (False, 0, None))


class EngineTests(EngineBase):
    """EngineBase: shift 09:00-18:00 (grace 10), Penalty Early Out ON (75 min, 0.25); the cut-off set to 16:30 here."""

    def setUp(self):
        super().setUp()
        self.set(early_out_half_day_before=time(16, 30))

    def test_leaving_before_1630_is_a_half_day_not_a_quarter_off(self):
        self.punch(DAY, time(9, 0), time(14, 30, 51))  # the 23 Nov case: a second-half punch, but well before 16:30
        rec = self.judge()
        self.assertEqual(
            (rec.status, rec.shifts_earned, rec.is_half_shift, rec.penalty_early_out, rec.penalty_deduction),
            ("half_shift", Decimal("0.50"), True, False, Decimal("0.00")),
        )
        self.assertEqual((rec.early_leave, rec.early_out_minutes), (False, 210))
        self.assertIn("Half Day for leaving early", rec.late_reason)
        self.assertNotIn("Penalty Early Out:", rec.late_reason)
        self.assertNotIn("Evening Early-Out", rec.late_reason)
        self.assertEqual(late_pool_summary([rec], 0, PayrollSettings.get())["early_out"], 0)

    def test_one_minute_either_side_of_1630(self):
        self.punch(DAY, time(9, 0), time(16, 29))
        self.assertEqual((self.judge().status, self.judge().shifts_earned), ("half_shift", Decimal("0.50")))
        self.punch(DAY, time(9, 0), time(16, 30))
        rec = self.judge()
        self.assertEqual((rec.status, rec.shifts_earned, rec.penalty_early_out), ("present", Decimal("0.75"), True))

    def test_between_1630_and_the_penalty_limit_keeps_the_quarter(self):
        self.punch(DAY, time(9, 0), time(16, 40))  # 80 min before 18:00
        rec = self.judge()
        self.assertEqual((rec.status, rec.shifts_earned, rec.penalty_early_out), ("present", Decimal("0.75"), True))

    def test_it_works_with_the_penalty_switched_off(self):
        self.set(early_out_penalty_enabled=False)
        self.punch(DAY, time(9, 0), time(15, 0))
        rec = self.judge()
        self.assertEqual((rec.status, rec.shifts_earned, rec.penalty_early_out), ("half_shift", Decimal("0.50"), False))

    def test_switched_off_the_penalty_applies_as_before(self):
        self.set(early_out_half_day_before=None)
        self.punch(DAY, time(9, 0), time(15, 0))
        rec = self.judge()
        self.assertEqual((rec.status, rec.shifts_earned, rec.penalty_early_out), ("present", Decimal("0.75"), True))

    def test_counted_in_the_late_pool_only_when_settings_say_so(self):
        self.set(early_out_penalty_in_late_pool=True)
        self.punch(DAY, time(9, 0), time(15, 0))
        rec = self.judge()
        self.assertEqual((rec.status, rec.early_leave), ("half_shift", True))
        self.assertIn("late pool", rec.late_reason)
        self.assertEqual(late_pool_summary([rec], 0, PayrollSettings.get())["early_out"], 1)

    def test_a_morning_only_day_is_unchanged(self):
        self.punch(DAY, time(9, 0), time(13, 0))  # nothing at/after 14:30: the ordinary Half Day
        rec = self.judge()
        self.assertEqual((rec.status, rec.shifts_earned), ("half_shift", Decimal("0.50")))
        self.assertNotIn("Half Day for leaving early", rec.late_reason or "")

    def test_a_quarter_arrival_is_not_also_deducted(self):
        self.punch(DAY, time(10, 40), time(15, 0))
        rec = self.judge()
        self.assertEqual((rec.arrival_zone, rec.status, rec.shifts_earned), ("quarter", "half_shift", Decimal("0.50")))
        self.assertIn("the day is a Half Day for leaving early, so nothing further is deducted", rec.late_reason)
        self.assertNotIn("0.25 shift deducted", rec.late_reason)

    def test_an_approved_evening_early_out_permission_moves_the_end_but_not_the_cutoff(self):
        EmployeePermission.objects.create(
            employee=self.emp, date=DAY, type=EmployeePermission.TYPE_EVENING_EARLY_OUT, status="approved"
        )
        self.punch(DAY, time(9, 0), time(15, 30))  # 90 min before the permitted 17:00, and before 16:30
        rec = self.judge()
        self.assertEqual((rec.status, rec.shifts_earned, rec.early_out_minutes), ("half_shift", Decimal("0.50"), 90))
        self.assertIn("approved Evening Early-Out permission", rec.late_reason)

    def test_a_second_half_casual_leave_may_leave_early(self):
        self.punch(DAY, time(9, 0), time(15, 0))
        rec = compute_day_record(self.emp, DAY, settings=PayrollSettings.get(), half_cl_dates={DAY: {"second_half"}})
        self.assertEqual((rec.status, rec.shifts_earned, rec.penalty_early_out), ("present", Decimal("1.00"), False))
        self.assertNotIn("Half Day for leaving early", rec.late_reason or "")

    def judge_with_leave(self, slot, half_cl=None):
        return compute_day_record(
            self.emp,
            DAY,
            settings=PayrollSettings.get(),
            half_day_leave_dates={DAY: slot},
            half_cl_dates={DAY: half_cl} if half_cl else {},
        )

    def test_an_unpaid_afternoon_half_day_leave_leaving_before_1630_is_a_half_day(self):
        # the 23 Nov case on production: approved afternoon half-day leave, last punch 14:30:51
        self.set(early_out_penalty_in_late_pool=True)
        self.punch(DAY, time(9, 0), time(14, 30, 51))
        rec = self.judge_with_leave("afternoon")
        self.assertEqual(
            (rec.status, rec.shifts_earned, rec.is_half_day_leave, rec.penalty_early_out, rec.early_leave),
            ("half_shift", Decimal("0.50"), True, False, False),
        )
        self.assertIn("the afternoon is the approved half-day leave (unpaid)", rec.late_reason)
        self.assertNotIn("Penalty Early Out", rec.late_reason)

    def test_an_afternoon_leave_leaving_at_or_after_1630_stays_a_full_day_without_penalty(self):
        self.punch(DAY, time(9, 0), time(16, 30))
        rec = self.judge_with_leave("afternoon")
        self.assertEqual((rec.status, rec.shifts_earned, rec.penalty_early_out), ("present", Decimal("1.00"), False))

    def test_a_paid_half_or_a_morning_leave_is_untouched(self):
        self.punch(DAY, time(9, 0), time(15, 0))
        # a paid half-day CL on the afternoon too: the CL pays that half, so the day stays 1.00
        rec = self.judge_with_leave("afternoon", half_cl={"second_half"})
        self.assertEqual((rec.status, rec.shifts_earned), ("present", Decimal("1.00")))
        # a morning half-day leave, yet they came all morning and left at 15:00: not this rule
        rec = self.judge_with_leave("morning")
        self.assertEqual((rec.status, rec.shifts_earned), ("present", Decimal("1.00")))
        self.assertNotIn("Half Day for leaving early", rec.late_reason or "")

    def test_payroll_pays_it_as_a_half_day(self):
        self.punch(DAY, time(9, 0), time(15, 0))
        self.punch(date(2026, 10, 21), time(9, 0), time(18, 5))
        b = _generate_staff_payroll(self.emp, 10, 2026)["slip"].breakdown_details
        days = {d["date"]: d for d in b["days"]}
        self.assertEqual((days["2026-10-20"]["shiftsCompleted"], days["2026-10-20"]["isPenaltyEarlyOut"]), (0.5, False))
        self.assertEqual(b["summary"]["workedDays"], 1.5)
        self.assertEqual(b["summary"]["penaltyEarlyOutDays"], 0)
        self.assertEqual(b["penaltyEarlyOut"]["halfDayBefore"], "16:30")


class SettingsApiTests(TestCase):
    def put(self, body, hdr=None):
        return self.client.put(
            "/api/payroll-settings",
            body,
            content_type="application/json",
            **(hdr or _bearer({"role": "hr", "hrUserId": _admin().id})),
        )

    def get_value(self):
        return self.client.get("/api/payroll-settings", **_bearer({"role": "hr", "hrUserId": _admin().id})).json()[
            "earlyOutHalfDayBefore"
        ]

    def test_default_is_1630(self):
        self.assertEqual(self.get_value(), "16:30")

    def test_a_time_is_saved_and_empty_switches_it_off(self):
        self.assertEqual(self.put({"earlyOutHalfDayBefore": "16:00"}).status_code, 200)
        self.assertEqual((PayrollSettings.get().early_out_half_day_before, self.get_value()), (time(16, 0), "16:00"))
        self.assertEqual(self.put({"earlyOutHalfDayBefore": ""}).status_code, 200)
        self.assertEqual((PayrollSettings.get().early_out_half_day_before, self.get_value()), (None, ""))
        self.assertEqual(self.put({"earlyOutHalfDayBefore": "16:30"}).status_code, 200)
        self.assertEqual(self.put({"earlyOutHalfDayBefore": None}).status_code, 200)
        self.assertIsNone(PayrollSettings.get().early_out_half_day_before)

    def test_nonsense_is_refused_and_nothing_is_saved(self):
        for value in ("25:00", "16:60", "4.30 pm", "abc", 1630):
            self.assertEqual(self.put({"earlyOutHalfDayBefore": value}).status_code, 400, value)
        self.assertEqual(PayrollSettings.get().early_out_half_day_before, time(16, 30))

    def test_a_branch_login_cannot_change_it(self):
        branch = Branch.objects.create(name="Half Day Unit")
        role = Role.objects.create(name="Half Day Editor", permissions={"settings.attendance": "edit"})
        user = HRUser.objects.create(
            username="halfday_branch", password_hash="x", role=role, branch=branch, is_super_admin=False
        )
        r = self.put({"earlyOutHalfDayBefore": "15:00"}, _bearer({"role": "hr", "hrUserId": user.id}))
        self.assertEqual((r.status_code, r.json()["error"]), (403, "company_wide_rule"))
        self.assertEqual(PayrollSettings.get().early_out_half_day_before, time(16, 30))
