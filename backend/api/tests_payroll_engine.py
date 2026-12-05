"""
Payroll engine and endpoints -the highest-stakes code in the system.

Attendance is fed in as manual AttendanceDayRecord rows (authoritative, see
attendance_final.compute_day_record) so every expected figure below is plain
arithmetic rather than a re-run of the punch classifier.

Calendar used throughout: February 2026 -it starts on a Sunday, so it has
exactly 24 Mon-Sat working days. A salary of 24,000 therefore has a daily
rate of exactly 1,000, and every figure can be checked by hand.

Two real defects found while writing this suite were pinned as expectedFailure tests until fixed: PATCH dropping
OT pay (fixed 2026-10-31) and regeneration dropping the advance deduction (fixed 2026-11-05). None is pinned now.

Run via: python manage.py test api.tests_payroll_engine -v 2
"""

from datetime import date, time
from decimal import Decimal
from types import SimpleNamespace
from unittest import mock

from django.test import TestCase

from .attendance_final import _holiday_dates_for_month
from .jwt_utils import sign_token
from .models import (
    Advance,
    AdvanceRepayment,
    AttendanceDayRecord,
    Branch,
    Employee,
    EmployeePermission,
    Holiday,
    HRUser,
    OvertimeRecord,
    Payroll,
    PayrollSettings,
    Role,
    SalarySlip,
)
from .payroll_views import (
    PayrollSkip,
    _build_working_days,
    _compute_hours,
    _d2,
    _generate_production_payroll,
    _generate_staff_payroll,
    _session_completed,
    late_shift_deduction,
)

MONTH, YEAR = 2, 2026
WORKING_DAYS = _build_working_days(MONTH, YEAR, False, set())


def _hr(branch=None, super_admin=True):
    if super_admin:
        admin, _ = HRUser.objects.get_or_create(
            username="pay_admin",
            defaults={"password_hash": "x", "is_super_admin": True},
        )
    else:
        role, _ = Role.objects.get_or_create(name="Payroll Officer", defaults={"permissions": {"payroll": "edit"}})
        admin, _ = HRUser.objects.get_or_create(
            username=f"pay_officer_{branch.id}",
            defaults={"password_hash": "x", "role": role, "branch": branch},
        )
    return {"HTTP_AUTHORIZATION": f"Bearer {sign_token({'role': 'hr', 'hrUserId': admin.id})}"}


def _configure(**fields) -> PayrollSettings:
    ps = PayrollSettings.get()
    for k, v in fields.items():
        setattr(ps, k, v)
    ps.save()
    return ps


def _staff(code="PAY_S", salary="24000.00", **kw) -> Employee:
    return Employee.objects.create(
        employee_code=code,
        first_name=code,
        last_name="Staff",
        employment_type="staff",
        status="active",
        salary_type="monthly",
        salary_amount=Decimal(salary),
        **kw,
    )


def _production(code="PAY_P", per_shift="500.00", **kw) -> Employee:
    return Employee.objects.create(
        employee_code=code,
        first_name=code,
        last_name="Prod",
        employment_type="production",
        status="active",
        salary_per_shift=Decimal(per_shift),
        **kw,
    )


def _day(emp, d, status="present", shifts="1.00", **kw):
    return AttendanceDayRecord.objects.create(
        employee=emp,
        date=d,
        status=status,
        shifts_earned=Decimal(shifts),
        is_half_shift=(status == "half_shift"),
        source="manual",
        **kw,
    )


def _present_all(emp, days=None, **kw):
    for d in days if days is not None else WORKING_DAYS:
        _day(emp, d, **kw)


def _breakdown(emp):
    return SalarySlip.objects.get(employee=emp, month=MONTH, year=YEAR).breakdown_details


def _rule(rule_id, low, high, rate, basis="basic", label=None):
    """One PF / ESI rule as the settings store it (high 0 = no upper limit)."""
    return {
        "id": rule_id,
        "label": label or rule_id,
        "basis": basis,
        "minAmount": low,
        "maxAmount": high,
        "ratePercent": rate,
    }


# ─────────────────────────────────────────────────────────────────────────────
#  Pure helpers
# ─────────────────────────────────────────────────────────────────────────────


class RoundingAndHoursTests(TestCase):
    def test_d2_rounds_half_up_not_bankers(self):
        self.assertEqual(_d2("2.675"), Decimal("2.68"))
        self.assertEqual(_d2("2.665"), Decimal("2.67"))
        self.assertEqual(_d2(0.125), Decimal("0.13"))
        self.assertEqual(_d2(10), Decimal("10.00"))

    def test_compute_hours_same_day(self):
        self.assertEqual(_compute_hours(time(9, 0), time(17, 30)), Decimal("8.50"))

    def test_compute_hours_crosses_midnight(self):
        self.assertEqual(_compute_hours(time(22, 0), time(6, 0)), Decimal("8.00"))

    def test_session_completed_needs_to_span_the_cutoff(self):
        cutoff = time(12, 40)
        self.assertTrue(_session_completed(time(9, 0), time(13, 0), cutoff))
        self.assertTrue(_session_completed(time(12, 40), time(12, 40), cutoff))  # boundaries count
        self.assertFalse(_session_completed(time(12, 41), time(15, 0), cutoff))  # arrived after
        self.assertFalse(_session_completed(time(9, 0), time(12, 39), cutoff))  # left before
        self.assertFalse(_session_completed(time(9, 0), None, cutoff))  # never punched out


class WorkingDayCalendarTests(TestCase):
    def test_sundays_are_never_working_days(self):
        days = _build_working_days(MONTH, YEAR, False, set())
        self.assertEqual(len(days), 24)
        self.assertNotIn(6, {d.weekday() for d in days})

    def test_saturday_off_removes_every_saturday(self):
        days = _build_working_days(MONTH, YEAR, True, set())
        self.assertEqual(len(days), 20)  # Feb 2026 has 4 Saturdays
        self.assertNotIn(5, {d.weekday() for d in days})

    def test_holidays_are_removed_but_a_sunday_holiday_costs_nothing_extra(self):
        days = _build_working_days(MONTH, YEAR, False, {date(2026, 2, 10), date(2026, 2, 8)})
        self.assertEqual(len(days), 23)  # Feb 8 is a Sunday, already excluded
        self.assertNotIn(date(2026, 2, 10), days)

    def test_leap_february(self):
        self.assertEqual(len(_build_working_days(2, 2028, False, set())), 25)


class LateDeductionSlabTests(TestCase):
    def _s(self, rows, field="late_deduction_slabs"):
        return SimpleNamespace(**{field: rows})

    def test_empty_table_means_no_deduction(self):
        self.assertEqual(late_shift_deduction(50, self._s([])), Decimal("0"))
        self.assertEqual(late_shift_deduction(50, self._s(None)), Decimal("0"))

    def test_below_first_threshold_is_free(self):
        s = self._s([{"fromLates": 3, "deductionShifts": 0.25}])
        self.assertEqual(late_shift_deduction(2, s), Decimal("0"))

    def test_threshold_is_inclusive_and_highest_match_wins(self):
        s = self._s(
            [
                {"fromLates": 1, "deductionShifts": 0.5},
                {"fromLates": 4, "deductionShifts": 1},
                {"fromLates": 8, "deductionShifts": 2},
            ]
        )
        self.assertEqual(late_shift_deduction(1, s), Decimal("0.5"))
        self.assertEqual(late_shift_deduction(3, s), Decimal("0.5"))
        self.assertEqual(late_shift_deduction(4, s), Decimal("1"))
        self.assertEqual(late_shift_deduction(7, s), Decimal("1"))
        self.assertEqual(late_shift_deduction(8, s), Decimal("2"))

    def test_last_row_holds_beyond_the_table(self):
        s = self._s([{"fromLates": 1, "deductionShifts": 1}])
        self.assertEqual(late_shift_deduction(500, s), Decimal("1"))

    def test_rows_may_be_stored_unsorted(self):
        s = self._s([{"fromLates": 8, "deductionShifts": 2}, {"fromLates": 1, "deductionShifts": 0.5}])
        self.assertEqual(late_shift_deduction(5, s), Decimal("0.5"))
        self.assertEqual(late_shift_deduction(9, s), Decimal("2"))

    def test_malformed_rows_are_skipped_not_fatal(self):
        s = self._s(
            [
                "garbage",
                {"fromLates": "x", "deductionShifts": 1},
                {"deductionShifts": 1},
                {"fromLates": 2, "deductionShifts": "bad"},
                {"fromLates": 2, "deductionShifts": 0.5},
            ]
        )
        self.assertEqual(late_shift_deduction(2, s), Decimal("0.5"))

    def test_slabs_field_selects_the_pool(self):
        s = SimpleNamespace(
            late_deduction_slabs=[{"fromLates": 1, "deductionShifts": 1}],
            prod_late_deduction_slabs=[{"fromLates": 1, "deductionShifts": 3}],
        )
        self.assertEqual(late_shift_deduction(1, s), Decimal("1"))
        self.assertEqual(late_shift_deduction(1, s, slabs_field="prod_late_deduction_slabs"), Decimal("3"))

    def test_shipped_default_is_a_quarter_shift_per_three_lates(self):
        ps = PayrollSettings.get()
        self.assertEqual(late_shift_deduction(2, ps), Decimal("0"))
        self.assertEqual(late_shift_deduction(3, ps), Decimal("0.25"))
        self.assertEqual(late_shift_deduction(5, ps), Decimal("0.25"))
        self.assertEqual(late_shift_deduction(6, ps), Decimal("0.5"))


# ─────────────────────────────────────────────────────────────────────────────
#  Staff engine
# ─────────────────────────────────────────────────────────────────────────────


class StaffPayrollTests(TestCase):
    def setUp(self):
        # No PF / ESI rules, no lates penalised, unless a test opts in.
        _configure(
            staff_pf_rules=[],
            staff_esi_rules=[],
            late_free_allowance=3,
            late_deduction_slabs=[],
            permission_monthly_cap=3,
            attendance_mode="simple",
            compensation_feature_enabled=True,
        )
        # a test that declares holidays must not leave them cached for the next one
        self.addCleanup(_holiday_dates_for_month.cache_clear)

    def _run(self, emp):
        return _generate_staff_payroll(emp, MONTH, YEAR)

    # ── eligibility ────────────────────────────────────────────────────────
    def test_skipped_without_a_salary(self):
        emp = _staff(salary="0")
        with self.assertRaisesMessage(PayrollSkip, "No Salary Amount"):
            self._run(emp)
        self.assertFalse(Payroll.objects.exists())

    # ── pro-rata ───────────────────────────────────────────────────────────
    def test_full_attendance_pays_exactly_the_salary(self):
        emp = _staff()
        _present_all(emp)
        p = self._run(emp)["payroll"]
        self.assertEqual(p.total_working_days, 24)
        self.assertEqual(p.gross_salary, Decimal("24000.00"))
        self.assertEqual(p.deductions, Decimal("0.00"))
        self.assertEqual(p.final_salary, Decimal("24000.00"))
        self.assertEqual(p.salary_mode, "monthly")
        self.assertEqual(p.status, "pending")

    def test_odd_working_day_count_does_not_lose_paise(self):
        # 8000 / 26 = 307.6923...: rounding the daily rate first used to make
        # a fully present employee's gross 7999.94. Here 23000 / 24 = 958.333...
        Holiday.objects.create(name="H1", date=date(2026, 2, 3))
        Holiday.objects.create(name="H2", date=date(2026, 2, 4))
        _holiday_dates_for_month.cache_clear()
        emp = _staff(salary="23000.00")
        days = _build_working_days(MONTH, YEAR, False, {date(2026, 2, 3), date(2026, 2, 4)})
        _present_all(emp, days)
        p = self._run(emp)["payroll"]
        # divided by the 24 days of the month (holidays included): 22 worked + 2 paid holidays = the full salary
        self.assertEqual(p.total_working_days, 24)
        self.assertEqual(p.gross_salary, Decimal("23000.00"))
        summary = _breakdown(emp)["summary"]
        self.assertEqual(
            (summary["workingDays"], summary["holidayDays"], summary["workedDays"], summary["effectivePaidDays"]),
            (22, 2, 22.0, 24.0),
        )

    def test_partial_attendance_is_prorated_by_working_days(self):
        emp = _staff()
        _present_all(emp, WORKING_DAYS[:18])
        for d in WORKING_DAYS[18:]:
            _day(emp, d, "absent", "0")
        p = self._run(emp)["payroll"]
        self.assertEqual(p.gross_salary, Decimal("18000.00"))
        self.assertEqual(p.final_salary, Decimal("18000.00"))
        self.assertEqual(p.absent_days, Decimal("6.0"))

    def test_days_with_no_record_count_as_absent(self):
        emp = _staff()
        _present_all(emp, WORKING_DAYS[:12])
        p = self._run(emp)["payroll"]
        self.assertEqual(p.gross_salary, Decimal("12000.00"))

    def test_half_shift_days_pay_half(self):
        emp = _staff()
        _present_all(emp, WORKING_DAYS[:22])
        for d in WORKING_DAYS[22:]:
            _day(emp, d, "half_shift", "0.50")
        p = self._run(emp)["payroll"]
        self.assertEqual(p.gross_salary, Decimal("23000.00"))
        summary = _breakdown(emp)["summary"]
        self.assertEqual((summary["fullShiftDays"], summary["halfShiftDays"]), (22, 2))
        self.assertEqual(summary["effectivePaidDays"], 23.0)

    def test_leave_request_days_are_unpaid_but_labelled_as_leave(self):
        emp = _staff()
        _present_all(emp, WORKING_DAYS[:20])
        for d in WORKING_DAYS[20:]:
            _day(emp, d, "on_leave", "0")
        p = self._run(emp)["payroll"]
        self.assertEqual(p.gross_salary, Decimal("20000.00"))
        summary = _breakdown(emp)["summary"]
        self.assertEqual((summary["unpaidLeaveDays"], summary["absentDays"]), (4, 0))

    def test_holiday_status_days_are_paid(self):
        emp = _staff()
        _present_all(emp, WORKING_DAYS[:22])
        for d in WORKING_DAYS[22:]:
            _day(emp, d, "holiday", "0")
        p = self._run(emp)["payroll"]
        self.assertEqual(p.gross_salary, Decimal("24000.00"))
        self.assertEqual(_breakdown(emp)["summary"]["paidLeaveDays"], 2)

    def test_a_public_holiday_is_paid_and_never_raises_the_daily_rate(self):
        # company policy (owner 2026-11-04): the salary is divided by the month without its Sundays, holidays INCLUDED
        # (24 in February 2026), never by the working days (23 here), and the holiday is paid at that same rate
        Holiday.objects.create(name="Founders Day", date=date(2026, 2, 10))
        _holiday_dates_for_month.cache_clear()
        emp = _staff(salary="24000.00")
        days = _build_working_days(MONTH, YEAR, False, {date(2026, 2, 10)})
        _present_all(emp, days[:11])
        p = self._run(emp)["payroll"]
        self.assertEqual(p.total_working_days, 24)
        self.assertEqual(p.gross_salary, Decimal("12000.00"))  # (11 worked + 1 holiday) x (24000 / 24)
        bd = _breakdown(emp)
        self.assertEqual(bd["earnings"]["dailyRate"], 1000.0)  # the same as in a month without a holiday
        self.assertEqual((bd["summary"]["workingDays"], bd["summary"]["holidayDays"]), (23, 1))
        self.assertEqual(p.absent_days, Decimal("12.0"))  # the working days not worked; the holiday is never absent

    def test_full_attendance_in_a_month_with_holidays_is_the_full_salary(self):
        for d in (date(2026, 2, 10), date(2026, 2, 11)):
            Holiday.objects.create(name=f"H {d}", date=d)
        _holiday_dates_for_month.cache_clear()
        emp = _staff(salary="27000.00")
        _present_all(emp, _build_working_days(MONTH, YEAR, False, {date(2026, 2, 10), date(2026, 2, 11)}))
        p = self._run(emp)["payroll"]
        self.assertEqual((p.gross_salary, p.final_salary), (Decimal("27000.00"), Decimal("27000.00")))
        self.assertEqual(_breakdown(emp)["earnings"]["dailyRate"], 1125.0)  # 27000 / 24, holidays or not

    def test_late_and_permission_deductions_use_the_same_rate_whatever_the_holidays(self):
        # one billable late = 1 shift: priced at salary / 24 days, the same with or without two holidays declared
        _configure(late_free_allowance=0, late_deduction_slabs=[{"fromLates": 1, "deductionShifts": 1}])
        plain = _staff(code="PAY_PLAIN", salary="24000.00")
        self._late_days(plain, 1)
        self.assertEqual(self._run(plain)["slip"].other_deductions, Decimal("1000.00"))
        for d in (date(2026, 2, 16), date(2026, 2, 17)):
            Holiday.objects.create(name=f"H {d}", date=d)
        _holiday_dates_for_month.cache_clear()
        with_holidays = _staff(code="PAY_HOL", salary="24000.00")
        working = _build_working_days(MONTH, YEAR, False, {date(2026, 2, 16), date(2026, 2, 17)})
        _day(with_holidays, working[0], is_late=True)
        _present_all(with_holidays, working[1:])
        slip = self._run(with_holidays)["slip"]
        self.assertEqual(slip.other_deductions, Decimal("1000.00"))  # not 24000 / 22 = 1090.91
        self.assertEqual(slip.gross_salary, Decimal("24000.00"))

    def test_a_holiday_before_the_joining_date_is_not_paid(self):
        for d in (date(2026, 2, 3), date(2026, 2, 24)):
            Holiday.objects.create(name=f"H {d}", date=d)
        _holiday_dates_for_month.cache_clear()
        emp = _staff(salary="24000.00", join_date="2026-02-16")
        working = _build_working_days(MONTH, YEAR, False, {date(2026, 2, 3), date(2026, 2, 24)})
        _present_all(emp, [d for d in working if d >= date(2026, 2, 16)])  # 11 working days from the 16th
        p = self._run(emp)["payroll"]
        # 11 worked + only the 24th's holiday = 12 days x 1000; the 3rd was before joining
        self.assertEqual(p.gross_salary, Decimal("12000.00"))
        self.assertEqual(_breakdown(emp)["summary"]["holidayDays"], 1)

    # ── PF / ESI / TDS ─────────────────────────────────────────────────────
    # PF below 25,000 Basic (12%) and ESI below 30,000 Basic (0.75%): two independent limits, both on the Basic
    # component of the salary split. A 24,000 salary has the automatic split: first portion 12,000, Basic 4,000.
    def _rules(self, pf_max=25000, esi_max=30000, basis="basic"):
        _configure(
            staff_pf_rules=[_rule("pf1", 0, pf_max, 12, basis)],
            staff_esi_rules=[_rule("esi1", 0, esi_max, "0.75", basis)],
        )

    def _slip(self, emp):
        return SalarySlip.objects.get(employee=emp, month=MONTH, year=YEAR)

    def test_nobody_gets_pf_or_esi_who_is_not_co_emp_however_the_rules_are_set(self):
        self._rules()
        emp = _staff(salary="20400.00")  # co_emp_enabled is off
        _present_all(emp)
        p = self._run(emp)["payroll"]
        slip = self._slip(emp)
        self.assertEqual((slip.pf_deduction, slip.esi_deduction, slip.tds_deduction), (Decimal("0.00"),) * 3)
        self.assertEqual(p.deductions, Decimal("0.00"))
        self.assertEqual(p.final_salary, Decimal("20400.00"))
        statutory = _breakdown(emp)["deductions"]["statutory"]
        self.assertEqual((statutory["category"], statutory["pfRule"], statutory["esiRule"]), ("none", None, None))

    def test_a_co_emp_employee_pays_the_rule_percentage_of_the_first_portion(self):
        self._rules()
        emp = _staff(salary="20400.00", co_emp_enabled=True)
        _present_all(emp)
        p = self._run(emp)["payroll"]
        # first portion = 50% of 20,400 = 10,200; Basic = 3,400 is inside both ranges
        # PF 12% of 10,200 = 1,224.00; ESI 0.75% of 10,200 = 76.50 (the same first-portion base, not the whole pay),
        # rounded up to 77.00 (owner 2026-11-10): deductions 1,301.00, net 20,400 - 1,301 = 19,099.00
        slip = self._slip(emp)
        self.assertEqual(slip.basic, Decimal("10200.00"))
        self.assertEqual((slip.pf_deduction, slip.esi_deduction), (Decimal("1224.00"), Decimal("77.00")))
        self.assertEqual(p.deductions, Decimal("1301.00"))
        self.assertEqual(p.final_salary, Decimal("19099.00"))
        statutory = _breakdown(emp)["deductions"]["statutory"]
        self.assertEqual(statutory["category"], "co_emp")
        self.assertEqual(statutory["pfWages"], 10200.0)
        self.assertEqual((statutory["pfRule"]["id"], statutory["pfRule"]["amountTested"]), ("pf1", 3400.0))
        self.assertEqual((statutory["esiRule"]["id"], statutory["rulesScope"]), ("esi1", "global"))
        self.assertEqual(_breakdown(emp)["deductions"]["pfRate"], 12.0)

    def test_pf_stops_above_its_limit_but_esi_has_its_own_independent_limit(self):
        self._rules(pf_max=25000, esi_max=30000)
        # A recorded split decides Basic: 27,000 is above the PF limit but below the ESI one.
        salary = Decimal("60000.00")
        parts = {
            "basic": Decimal("27000"),
            "da": Decimal("1500"),
            "retaining_allowance": Decimal("1500"),
            "other_allowance": Decimal("10000"),
            "petrol_allowance": Decimal("5000"),
            "hra": Decimal("10000"),
            "special_allowance": Decimal("3000"),
            "ca": Decimal("2000"),
        }
        from . import salary_split

        emp = _staff(salary=str(salary), co_emp_enabled=True, **{salary_split.COLUMNS[c]: v for c, v in parts.items()})
        _present_all(emp)
        self._run(emp)
        slip = self._slip(emp)
        self.assertEqual(slip.pf_deduction, Decimal("0.00"))  # Basic 27,000 > 25,000
        self.assertEqual(slip.esi_deduction, Decimal("225.00"))  # 0.75% of the 30,000 first portion

    def test_a_limit_is_inclusive_and_the_amount_is_the_full_monthly_basic(self):
        parts = {
            "basic": Decimal("25000"),
            "da": Decimal("2500"),
            "retaining_allowance": Decimal("2500"),
            "other_allowance": Decimal("15000"),
            "petrol_allowance": Decimal("5000"),
            "hra": Decimal("5000"),
            "special_allowance": Decimal("3000"),
            "ca": Decimal("2000"),
        }
        from . import salary_split

        emp = _staff(salary="60000.00", co_emp_enabled=True, **{salary_split.COLUMNS[c]: v for c, v in parts.items()})
        _present_all(emp, WORKING_DAYS[:12])  # half the month: a part month must not change who is eligible
        self._rules(pf_max=25000)
        self._run(emp)
        self.assertEqual(self._slip(emp).pf_deduction, Decimal("1800.00"))  # 12% of (30,000 x 12/24); 25,000 is IN
        self._rules(pf_max="24999.99")
        self._run(emp)
        self.assertEqual(self._slip(emp).pf_deduction, Decimal("0.00"))  # Basic 25,000 is above 24,999.99

    def test_the_first_matching_rule_wins_and_a_zero_max_has_no_upper_limit(self):
        _configure(
            staff_pf_rules=[_rule("low", 0, 5000, 10, label="Low"), _rule("high", "5000.01", 0, 4, label="High")],
        )
        emp = _staff(salary="24000.00", co_emp_enabled=True)  # Basic 4,000 -> "Low"
        rich = _staff(code="PAY_R", salary="60000.00", co_emp_enabled=True)  # Basic 10,000 -> "High" (no upper limit)
        for e in (emp, rich):
            _present_all(e)
            self._run(e)
        self.assertEqual(self._slip(emp).pf_deduction, Decimal("1200.00"))  # 10% of 12,000
        self.assertEqual(self._slip(rich).pf_deduction, Decimal("1200.00"))  # 4% of 30,000
        self.assertEqual(_breakdown(rich)["deductions"]["statutory"]["pfRule"]["label"], "High")

    def test_a_basis_can_be_the_first_portion_or_the_whole_salary(self):
        # first portion of a 24,000 salary is 12,000; the total is 24,000
        _configure(
            staff_pf_rules=[_rule("fp", 0, 12000, 12, "first_portion")],
            staff_esi_rules=[_rule("t", 0, 23999, 1, "total")],
        )
        emp = _staff(salary="24000.00", co_emp_enabled=True)
        _present_all(emp)
        self._run(emp)
        slip = self._slip(emp)
        self.assertEqual(slip.pf_deduction, Decimal("1440.00"))  # 12,000 is inside 0..12,000
        self.assertEqual(slip.esi_deduction, Decimal("0.00"))  # 24,000 is above 23,999

    def test_no_matching_rule_and_no_rules_at_all_deduct_nothing(self):
        emp = _staff(salary="24000.00", co_emp_enabled=True)
        _present_all(emp)
        self._run(emp)  # no rules configured at all
        self.assertEqual(self._slip(emp).total_deductions, Decimal("0.00"))
        _configure(staff_pf_rules=[_rule("far", 90000, 0, 12)])
        self._run(emp)
        slip = self._slip(emp)
        self.assertEqual((slip.pf_deduction, slip.esi_deduction), (Decimal("0.00"), Decimal("0.00")))
        self.assertIn("no PF or ESI rule", _breakdown(emp)["deductions"]["statutory"]["reason"])

    def test_pf_is_prorated_with_attendance(self):
        self._rules()
        emp = _staff(salary="24000.00", co_emp_enabled=True)
        _present_all(emp, WORKING_DAYS[:12])
        self._run(emp)
        slip = self._slip(emp)
        self.assertEqual(slip.basic, Decimal("6000.00"))
        self.assertEqual(slip.pf_deduction, Decimal("720.00"))
        self.assertEqual(slip.esi_deduction, Decimal("45.00"))

    def test_a_zero_percent_rule_deducts_nothing(self):
        _configure(staff_pf_rules=[_rule("zero", 0, 0, 0)], staff_esi_rules=[_rule("zero", 0, 0, 0)])
        emp = _staff(salary="20000.00", co_emp_enabled=True)
        _present_all(emp)
        p = self._run(emp)["payroll"]
        self.assertEqual(p.deductions, Decimal("0.00"))

    def test_a_tds_employee_pays_tds_only_on_everything_earned(self):
        self._rules()
        emp = _staff(salary="24000.00", co_emp_enabled=False, tds_enabled=True, tds_percent=Decimal("10"))
        _present_all(emp, WORKING_DAYS[:18])  # earned 18,000
        p = self._run(emp)["payroll"]
        slip = self._slip(emp)
        self.assertEqual((slip.pf_deduction, slip.esi_deduction), (Decimal("0.00"), Decimal("0.00")))
        self.assertEqual((slip.tds_deduction, slip.tds_percent), (Decimal("1800.00"), Decimal("10.00")))
        self.assertEqual((p.tds_deduction, p.tds_percent), (Decimal("1800.00"), Decimal("10.00")))
        self.assertEqual((slip.total_deductions, slip.net_salary), (Decimal("1800.00"), Decimal("16200.00")))
        self.assertEqual((p.deductions, p.final_salary), (Decimal("1800.00"), Decimal("16200.00")))
        statutory = _breakdown(emp)["deductions"]["statutory"]
        self.assertEqual(statutory["category"], "tds")
        self.assertEqual(statutory["tds"], {"percent": 10.0, "base": 18000.0, "amount": 1800.0})

    def test_tds_is_taken_from_the_whole_earned_pay_including_ot_and_never_for_others(self):
        _configure(compensation_feature_enabled=True)
        emp = _staff(salary="24000.00", tds_enabled=True, tds_percent=Decimal("5"))
        _present_all(emp)
        OvertimeRecord.objects.create(
            employee=emp,
            date=WORKING_DAYS[2],
            last_punch_out=time(21, 0),
            ot_minutes=120,
            status=OvertimeRecord.STATUS_ANNOUNCED,
            compensation_type=OvertimeRecord.TYPE_PAY,
        )
        other = _staff(code="PAY_X", salary="24000.00", co_emp_enabled=False)  # in no category
        _present_all(other)
        self._run(emp)
        self._run(other)
        slip = self._slip(emp)
        # 24,000 + 1,000 OT pay (one day's equivalent) = 25,000 earned -> 5% = 1,250
        self.assertEqual((slip.ot_amount, slip.tds_deduction), (Decimal("1000.00"), Decimal("1250.00")))
        self.assertEqual(slip.net_salary, Decimal("23750.00"))
        self.assertEqual(self._slip(other).tds_deduction, Decimal("0.00"))
        self.assertIsNone(self._slip(other).tds_percent)
        self.assertIsNone(_breakdown(other)["deductions"]["statutory"]["tds"])

    def test_a_tds_employee_with_no_percentage_pays_no_tds(self):
        emp = _staff(salary="24000.00", tds_enabled=True, tds_percent=None)
        _present_all(emp)
        p = self._run(emp)["payroll"]
        self.assertEqual((p.deductions, self._slip(emp).tds_percent), (Decimal("0.00"), None))

    def test_bad_data_with_both_flags_set_is_still_treated_as_tds_only(self):
        self._rules()
        emp = _staff(salary="24000.00", co_emp_enabled=True, tds_enabled=True, tds_percent=Decimal("10"))
        _present_all(emp)
        self._run(emp)
        slip = self._slip(emp)
        self.assertEqual((slip.pf_deduction, slip.esi_deduction, slip.tds_deduction), (0, 0, Decimal("2400.00")))

    def test_advance_and_late_penalty_stack_with_pf_esi_and_tds_in_the_net(self):
        _configure(
            late_free_allowance=0,
            late_deduction_slabs=[{"fromLates": 1, "deductionShifts": 1}],
            staff_pf_rules=[_rule("pf1", 0, 0, 12)],
        )
        emp = _staff(salary="24000.00", co_emp_enabled=True)
        for d in WORKING_DAYS[:1]:
            _day(emp, d, is_late=True)
        for d in WORKING_DAYS[1:]:
            _day(emp, d)
        adv = Advance.objects.create(
            employee=emp, advance_type="salary", amount=Decimal("500"), status="approved",
            total_repaid=Decimal("0"), outstanding=Decimal("500"),
        )  # fmt: skip
        AdvanceRepayment.objects.create(advance=adv, month=MONTH, year=YEAR, amount=Decimal("500"))
        p = self._run(emp)["payroll"]
        slip = self._slip(emp)
        # PF 1,440 + advance 500 + late 1 shift (1,000) = 2,940
        self.assertEqual((slip.pf_deduction, slip.advance_deduction, slip.other_deductions), (1440, 500, 1000))
        self.assertEqual((p.deductions, p.final_salary), (Decimal("2940.00"), Decimal("21060.00")))

    # ── late penalties ─────────────────────────────────────────────────────
    def _late_days(self, emp, n):
        for d in WORKING_DAYS[:n]:
            _day(emp, d, is_late=True)
        for d in WORKING_DAYS[n:]:
            _day(emp, d)

    def test_lates_within_the_free_allowance_cost_nothing(self):
        _configure(late_free_allowance=3, late_deduction_slabs=[{"fromLates": 1, "deductionShifts": 1}])
        emp = _staff()
        self._late_days(emp, 3)
        p = self._run(emp)["payroll"]
        self.assertEqual(p.deductions, Decimal("0.00"))

    def test_billable_lates_map_through_the_slab_table_to_shifts_of_pay(self):
        _configure(
            late_free_allowance=3,
            late_deduction_slabs=[{"fromLates": 1, "deductionShifts": 0.5}, {"fromLates": 4, "deductionShifts": 1}],
        )
        emp = _staff()
        self._late_days(emp, 5)  # 2 billable -> 0.5 shift -> 500
        p = self._run(emp)["payroll"]
        self.assertEqual(p.deductions, Decimal("500.00"))
        self.assertEqual(p.final_salary, Decimal("23500.00"))
        lateness = _breakdown(emp)["deductions"]["lateSummary"]
        self.assertEqual((lateness["totalLateCount"], lateness["billableLateCount"]), (5, 2))

    def test_only_permissions_beyond_the_monthly_cap_join_the_late_pool(self):
        # Cap is 3 (default) -6 approved permissions this month means 3 are
        # excess; the other 3 are in-cap and protective, so they contribute
        # nothing to the pool at all.
        _configure(
            late_free_allowance=3,
            late_deduction_slabs=[{"fromLates": 1, "deductionShifts": 0.5}],
            permission_monthly_cap=3,
        )
        emp = _staff()
        self._late_days(emp, 2)
        for day in range(2, 8):
            EmployeePermission.objects.create(employee=emp, date=date(2026, 2, day), status="approved")
        # A pending and a rejected permission must not count, in-cap or not.
        EmployeePermission.objects.create(employee=emp, date=date(2026, 2, 9), status="pending")
        EmployeePermission.objects.create(employee=emp, date=date(2026, 2, 10), status="rejected")
        p = self._run(emp)["payroll"]
        # 2 lates + 3 excess permissions = 5, minus 3 free = 2 billable -> 0.5 shift
        self.assertEqual(p.deductions, Decimal("500.00"))
        lateness = _breakdown(emp)["deductions"]["lateSummary"]
        self.assertEqual(lateness["excessPermissionCount"], 3)

    def test_in_cap_permissions_cost_nothing_at_all(self):
        _configure(late_free_allowance=0, late_deduction_slabs=[{"fromLates": 1, "deductionShifts": 1}])
        emp = _staff()
        for day in (2, 3, 4):  # exactly the default cap of 3 -none excess
            EmployeePermission.objects.create(employee=emp, date=date(2026, 2, day), status="approved")
        p = self._run(emp)["payroll"]
        self.assertEqual(p.deductions, Decimal("0.00"))

    def test_empty_slab_table_switches_the_penalty_off(self):
        _configure(late_free_allowance=0, late_deduction_slabs=[])
        emp = _staff()
        self._late_days(emp, 10)
        self.assertEqual(self._run(emp)["payroll"].deductions, Decimal("0.00"))

    def test_early_out_joins_the_same_pool_as_late_in(self):
        # The old separate "Without Permission" pool is retired -Evening
        # Early-Out occurrences now draw on the exact same combined pool as
        # Morning Late-In.
        _configure(late_free_allowance=0, late_deduction_slabs=[{"fromLates": 2, "deductionShifts": 1}])
        emp = _staff()
        for d in WORKING_DAYS[:2]:
            _day(emp, d, is_late=False, early_leave=True)
        for d in WORKING_DAYS[2:]:
            _day(emp, d)
        p = self._run(emp)["payroll"]
        self.assertEqual(p.deductions, Decimal("1000.00"))
        lateness = _breakdown(emp)["deductions"]["lateSummary"]
        self.assertEqual(lateness["earlyOutCount"], 2)

    # ── advances ───────────────────────────────────────────────────────────
    def _advance(self, emp, amount, repayments):
        adv = Advance.objects.create(
            employee=emp,
            advance_type="salary",
            amount=Decimal(amount),
            status="approved",
            total_repaid=Decimal("0"),
            outstanding=Decimal(amount),
        )
        for m, amt in repayments:
            AdvanceRepayment.objects.create(advance=adv, month=m, year=YEAR, amount=Decimal(amt))
        return adv

    def test_this_months_advance_repayment_is_deducted(self):
        emp = _staff()
        _present_all(emp)
        self._advance(emp, "5000.00", [(2, "2000.00"), (3, "3000.00")])
        p = self._run(emp)["payroll"]
        self.assertEqual(p.deductions, Decimal("2000.00"))  # March's instalment is left alone
        self.assertEqual(p.final_salary, Decimal("22000.00"))

    def test_deducted_repayment_is_marked_processed_and_the_advance_updated(self):
        emp = _staff()
        _present_all(emp)
        adv = self._advance(emp, "5000.00", [(2, "2000.00"), (3, "3000.00")])
        self._run(emp)
        adv.refresh_from_db()
        self.assertEqual(adv.total_repaid, Decimal("2000.00"))
        self.assertEqual(adv.outstanding, Decimal("3000.00"))
        self.assertEqual(adv.status, "approved")
        self.assertTrue(AdvanceRepayment.objects.get(advance=adv, month=2).is_processed)
        self.assertFalse(AdvanceRepayment.objects.get(advance=adv, month=3).is_processed)

    def test_final_repayment_closes_the_advance(self):
        emp = _staff()
        _present_all(emp)
        adv = self._advance(emp, "2000.00", [(2, "2000.00")])
        self._run(emp)
        adv.refresh_from_db()
        self.assertEqual((adv.outstanding, adv.status), (Decimal("0.00"), "closed"))

    def test_someone_elses_advance_is_never_deducted(self):
        emp, other = _staff(), _staff("PAY_S2")
        _present_all(emp)
        self._advance(other, "5000.00", [(2, "2000.00")])
        self.assertEqual(self._run(emp)["payroll"].deductions, Decimal("0.00"))

    # ── overtime ───────────────────────────────────────────────────────────
    def _ot(self, emp, day, **kw):
        defaults = dict(
            last_punch_out=time(20, 0),
            ot_minutes=120,
            status=OvertimeRecord.STATUS_ANNOUNCED,
            compensation_type=OvertimeRecord.TYPE_PAY,
        )
        defaults.update(kw)
        return OvertimeRecord.objects.create(employee=emp, date=day, **defaults)

    def test_announced_pay_ot_adds_a_days_salary_each(self):
        emp = _staff()
        _present_all(emp)
        self._ot(emp, date(2026, 2, 2))
        self._ot(emp, date(2026, 2, 3))
        p = self._run(emp)["payroll"]
        self.assertEqual(p.ot_amount, Decimal("2000.00"))
        self.assertEqual(p.gross_salary, Decimal("24000.00"))  # OT is kept out of gross
        self.assertEqual(p.final_salary, Decimal("26000.00"))

    def test_only_announced_pay_ot_in_this_month_counts(self):
        emp = _staff()
        _present_all(emp)
        self._ot(emp, date(2026, 2, 2), status=OvertimeRecord.STATUS_DETECTED)
        self._ot(emp, date(2026, 2, 3), compensation_type=OvertimeRecord.TYPE_RELAXATION)
        self._ot(emp, date(2026, 2, 4), status=OvertimeRecord.STATUS_REJECTED)
        self._ot(emp, date(2026, 3, 2))
        self.assertEqual(self._run(emp)["payroll"].ot_amount, Decimal("0.00"))

    def test_ot_is_ignored_when_the_compensation_feature_is_off(self):
        _configure(compensation_feature_enabled=False)
        emp = _staff()
        _present_all(emp)
        self._ot(emp, date(2026, 2, 2))
        p = self._run(emp)["payroll"]
        self.assertEqual((p.ot_amount, p.final_salary), (Decimal("0.00"), Decimal("24000.00")))

    # ── regeneration ───────────────────────────────────────────────────────
    def test_regenerating_updates_in_place_rather_than_duplicating(self):
        emp = _staff()
        _present_all(emp, WORKING_DAYS[:12])
        self._run(emp)
        # The first run stored auto rows for the empty days; HR now corrects them.
        AttendanceDayRecord.objects.filter(employee=emp, date__in=WORKING_DAYS[12:]).update(
            status="present",
            shifts_earned=Decimal("1.00"),
            source="manual",
        )
        self._run(emp)
        self.assertEqual(Payroll.objects.filter(employee=emp).count(), 1)
        self.assertEqual(SalarySlip.objects.filter(employee=emp).count(), 1)
        self.assertEqual(Payroll.objects.get(employee=emp).gross_salary, Decimal("24000.00"))

    def test_slip_number_and_breakdown_are_stored(self):
        emp = _staff()
        _present_all(emp)
        self._run(emp)
        slip = SalarySlip.objects.get(employee=emp)
        self.assertEqual(slip.slip_number, "SS/PAY_S/2026/02")
        b = slip.breakdown_details
        self.assertEqual(b["type"], "staff")
        self.assertEqual(len(b["days"]), 24)
        self.assertEqual(b["earnings"]["grossSalary"], 24000.0)
        self.assertEqual(b["netSalary"], 24000.0)

    def test_regenerating_keeps_a_cleared_payroll_cleared(self):
        # owner 2026-11-05: Mark as Cleared = "I verified this salary"; generating the month again keeps it (the figures
        # are worked out again), however many times
        emp, other = _staff(), _staff("PAY_S2")
        _present_all(emp)
        _present_all(other)
        first = self._run(emp)["payroll"]
        self._run(other)
        Payroll.objects.filter(pk=first.pk).update(status=Payroll.STATUS_PAID)
        for _ in range(3):
            again = self._run(emp)["payroll"]
            self.assertEqual(again.pk, first.pk)
            self.assertEqual(Payroll.objects.get(pk=first.pk).status, Payroll.STATUS_PAID)
            self._run(other)
            self.assertEqual(
                Payroll.objects.get(employee=other).status, Payroll.STATUS_PENDING
            )  # not verified: pending
        # the figures still follow the attendance: a day changed after clearing is picked up, the status stays
        AttendanceDayRecord.objects.filter(employee=emp, date=WORKING_DAYS[0]).update(status="absent", shifts_earned=0)
        p = self._run(emp)["payroll"]
        self.assertEqual((p.status, p.final_salary), (Payroll.STATUS_PAID, Decimal("23000.00")))

    def test_regeneration_keeps_the_advance_deduction(self):
        # Fixed 2026-11-05 (pinned as a known defect 2026-09-24): generation marks the month's repayments processed,
        # and the lookup used to take unprocessed ones only, so re-running the same month (e.g. after correcting an
        # attendance record) found nothing to deduct: the deduction silently dropped to 0 while the advance stayed
        # "Completed". The second run still deducts 2000, and the advance is not counted as repaid twice.
        emp = _staff()
        _present_all(emp)
        adv = self._advance(emp, "5000.00", [(2, "2000.00")])
        self._run(emp)
        again = self._run(emp)["payroll"]
        self.assertEqual(again.deductions, Decimal("2000.00"))
        self.assertEqual(again.final_salary, Decimal("22000.00"))
        slip = SalarySlip.objects.get(employee=emp, month=MONTH, year=YEAR)
        self.assertEqual(slip.advance_deduction, Decimal("2000.00"))
        adv.refresh_from_db()
        self.assertEqual((adv.total_repaid, adv.outstanding), (Decimal("2000.00"), Decimal("3000.00")))

    def test_a_general_advance_and_a_term_loan_instalment_are_deducted_together_on_every_run(self):
        emp = _staff()
        _present_all(emp)
        general = self._advance(emp, "2500.00", [(2, "2500.00")])
        loan = self._advance(emp, "6000.00", [(2, "1000.00"), (3, "1000.00")])
        Advance.objects.filter(pk=loan.pk).update(advance_type="term", emi_amount=Decimal("1000.00"))
        for _ in range(3):  # generated, then generated again twice
            p = self._run(emp)["payroll"]
            self.assertEqual(p.deductions, Decimal("3500.00"))
            self.assertEqual(
                SalarySlip.objects.get(employee=emp, month=MONTH, year=YEAR).advance_deduction, p.deductions
            )
        general.refresh_from_db()
        loan.refresh_from_db()
        self.assertEqual((general.total_repaid, general.status), (Decimal("2500.00"), "closed"))
        self.assertEqual((loan.total_repaid, loan.outstanding), (Decimal("1000.00"), Decimal("5000.00")))
        self.assertFalse(AdvanceRepayment.objects.get(advance=loan, month=3).is_processed)

    def test_a_deduction_an_earlier_run_dropped_comes_back_on_the_next_run(self):
        # What a run before the fix left behind: the repayment processed and the advance closed, the saved payroll
        # without it. Generating the month again deducts it again (a staff payroll is the month's only payroll).
        emp = _staff()
        _present_all(emp)
        adv = self._advance(emp, "2000.00", [(2, "2000.00")])
        AdvanceRepayment.objects.filter(advance=adv).update(is_processed=True)
        Advance.objects.filter(pk=adv.pk).update(total_repaid=Decimal("2000.00"), outstanding=0, status="closed")
        p = self._run(emp)["payroll"]
        self.assertEqual(p.deductions, Decimal("2000.00"))
        adv.refresh_from_db()
        self.assertEqual((adv.total_repaid, adv.status), (Decimal("2000.00"), "closed"))


# ─────────────────────────────────────────────────────────────────────────────
#  Production engine
# ─────────────────────────────────────────────────────────────────────────────


class ProductionPayrollTests(TestCase):
    START, END = date(2026, 2, 2), date(2026, 2, 11)  # 10 days, Mon-Wed of the next week

    def setUp(self):
        _configure(prod_pf_rules=[], prod_esi_rules=[], prod_late_detection_enabled=False)

    def _run(self, emp):
        return _generate_production_payroll(emp, self.START, self.END)

    def _work(self, emp, full=5, one_and_half=5):
        d = self.START
        from datetime import timedelta

        for _ in range(one_and_half):
            _day(emp, d, shifts="1.50")
            d += timedelta(days=1)
        for _ in range(full):
            _day(emp, d, shifts="1.00")
            d += timedelta(days=1)

    def test_skipped_without_a_rate_per_shift(self):
        emp = _production(per_shift="0")
        with self.assertRaisesMessage(PayrollSkip, "No Salary Per Shift"):
            self._run(emp)

    def test_pay_is_total_shifts_times_rate(self):
        emp = _production()
        self._work(emp)  # 5 x 1.5 + 5 x 1.0 = 12.5 shifts
        p = self._run(emp)["payroll"]
        self.assertEqual(p.gross_salary, Decimal("6250.00"))
        self.assertEqual(p.final_salary, Decimal("6250.00"))
        self.assertEqual(p.salary_mode, "shift")
        self.assertEqual((p.period_start, p.period_end), (self.START, self.END))
        self.assertEqual(p.present_days, Decimal("12.5"))

    def test_absent_days_earn_nothing(self):
        emp = _production()
        self._work(emp, full=3, one_and_half=0)
        p = self._run(emp)["payroll"]
        self.assertEqual(p.gross_salary, Decimal("1500.00"))
        self.assertEqual(p.absent_days, Decimal("7.0"))

    def _slip(self, emp):
        return SalarySlip.objects.get(employee=emp)

    def test_no_production_deductions_for_an_employee_who_is_not_co_emp(self):
        _configure(prod_pf_rules=[_rule("p", 0, 0, 12, "total")], prod_esi_rules=[_rule("e", 0, 0, 1, "total")])
        emp = _production()
        self._work(emp)
        self.assertEqual(self._run(emp)["payroll"].deductions, Decimal("0.00"))

    def test_a_co_emp_worker_pays_the_rule_percentage_of_the_per_day_shift_salary_part_of_the_period_pay(self):
        _configure(
            prod_pf_rules=[_rule("p", 0, 25000, 12, "total")], prod_esi_rules=[_rule("e", 0, 30000, "0.75", "total")]
        )
        # Overall Shift Salary 500 = Per-Day Shift Salary 250 + Others 250 (owner 2026-12-05)
        emp = _production(co_emp_enabled=True, production_split={"shiftSalary": 250, "others": 250})
        self._work(emp)  # gross 6,250 -> monthly equivalent 12,500, inside both ranges
        p = self._run(emp)["payroll"]
        slip = self._slip(emp)
        # shift salary part = 12.5 x 250 = 3,125 -> PF 12% = 375.00, ESI 0.75% = 23.4375 -> 23.44 -> rounded up to 24.00
        # (owner 2026-11-10); net 6,250 - 399 = 5,851.00 (pay is still 12.5 shifts x the overall 500)
        self.assertEqual((slip.pf_deduction, slip.esi_deduction), (Decimal("375.00"), Decimal("24.00")))
        self.assertEqual(p.final_salary, Decimal("5851.00"))
        statutory = _breakdown_for_period(emp)["deductions"]["statutory"]
        self.assertEqual((statutory["pfWages"], statutory["pfRule"]["amountTested"]), (3125.0, 12500.0))

    def test_eligibility_is_the_monthly_equivalent_of_the_chosen_basis(self):
        # monthly equivalent 25,000 (12.5 shifts x 1,000 x 2); with 200 + 800 the Basic (Per-Day Shift Salary) share is a
        # fifth of it, 5,000
        _configure(
            prod_pf_rules=[_rule("basic", 0, 5000, 12, "basic")],
            prod_esi_rules=[_rule("total", 0, 24999, 1, "total")],
        )
        emp = _production(
            per_shift="1000.00", co_emp_enabled=True, production_split={"shiftSalary": 200, "others": 800}
        )
        self._work(emp)
        self._run(emp)
        slip = self._slip(emp)
        self.assertEqual(slip.pf_deduction, Decimal("300.00"))  # Basic 5,000 <= 5,000: 12% of the 2,500 shift salary
        self.assertEqual(slip.esi_deduction, Decimal("0.00"))  # 25,000 is above 24,999
        deductions = _breakdown_for_period(emp)["deductions"]
        self.assertEqual(deductions["monthlyEquivalent"], 25000.0)
        self.assertEqual(deductions["statutory"]["eligibility"]["basic"], 5000.0)

    def test_bands_are_chosen_by_monthly_equivalent_and_a_zero_max_has_no_upper_limit(self):
        _configure(
            prod_pf_rules=[
                _rule("low", 0, 10000, 0, "total", "Low"),
                _rule("mid", "10000.01", 20000, 12, "total", "Mid"),
                _rule("top", "20000.01", 0, 10, "total", "Top"),
            ],
            prod_esi_rules=[_rule("mid", "10000.01", 20000, 1, "total", "Mid")],
        )
        mid = _production(co_emp_enabled=True)
        top = _production(code="PAY_T", per_shift="1000.00", co_emp_enabled=True)
        for emp in (mid, top):
            self._work(emp)
            self._run(emp)
        self.assertEqual(_breakdown_for_period(mid)["deductions"]["statutory"]["pfRule"]["label"], "Mid")  # 12,500
        self.assertEqual(_breakdown_for_period(top)["deductions"]["statutory"]["pfRule"]["label"], "Top")  # 25,000
        # no split recorded: all of the pay is Per-Day Shift Salary (owner 2026-12-05). Mid: PF 12% of 6,250 = 750, ESI 1%
        # = 62.50 rounded up to the next rupee (owner 2026-11-10); Top: PF 10% of 12,500
        self.assertEqual(
            (self._slip(mid).pf_deduction, self._slip(mid).esi_deduction), (Decimal("750.00"), Decimal("63.00"))
        )
        self.assertEqual((self._slip(top).pf_deduction, self._slip(top).esi_deduction), (Decimal("1250.00"), 0))

    def test_a_tds_worker_pays_tds_on_the_period_gross_and_no_pf_or_esi(self):
        _configure(prod_pf_rules=[_rule("p", 0, 0, 12, "total")], prod_esi_rules=[_rule("e", 0, 0, 1, "total")])
        emp = _production(tds_enabled=True, tds_percent=Decimal("2.5"))
        self._work(emp)  # gross 6,250
        p = self._run(emp)["payroll"]
        slip = self._slip(emp)
        self.assertEqual((slip.pf_deduction, slip.esi_deduction), (0, 0))
        self.assertEqual((slip.tds_deduction, slip.tds_percent), (Decimal("156.25"), Decimal("2.50")))  # 2.5% of 6,250
        # TDS keeps its paise; the net 6,250 - 156.25 = 6,093.75 is rounded up to 6,094.00 (owner 2026-11-10)
        self.assertEqual(
            (p.tds_deduction, p.deductions, p.final_salary), (Decimal("156.25"),) * 2 + (Decimal("6094.00"),)
        )
        self.assertEqual(_breakdown_for_period(emp)["deductions"]["tds"], 156.25)

    def test_regenerating_a_period_keeps_its_advance_and_another_period_never_takes_it_again(self):
        emp = _production()
        self._work(emp)
        adv = Advance.objects.create(
            employee=emp, advance_type="general", amount=Decimal("1000"), status="approved",
            total_repaid=Decimal("0"), outstanding=Decimal("1000"),
        )  # fmt: skip
        AdvanceRepayment.objects.create(advance=adv, month=2, year=YEAR, amount=Decimal("1000"))
        first = self._run(emp)["payroll"]
        again = self._run(emp)["payroll"]  # the same period, generated again
        self.assertEqual((first.deductions, again.deductions), (Decimal("1000.00"), Decimal("1000.00")))
        later = _generate_production_payroll(emp, date(2026, 2, 16), date(2026, 2, 21))["payroll"]  # also ends in Feb
        self.assertEqual(later.deductions, Decimal("0.00"))
        adv.refresh_from_db()
        self.assertEqual(adv.total_repaid, Decimal("1000.00"))

    def test_advance_is_attributed_to_the_month_the_period_ends_in(self):
        emp = _production()
        self._work(emp)
        adv = Advance.objects.create(
            employee=emp,
            advance_type="salary",
            amount=Decimal("1000"),
            status="approved",
            total_repaid=Decimal("0"),
            outstanding=Decimal("1000"),
        )
        AdvanceRepayment.objects.create(advance=adv, month=2, year=YEAR, amount=Decimal("1000"))
        AdvanceRepayment.objects.create(advance=adv, month=1, year=YEAR, amount=Decimal("999"))
        p = self._run(emp)["payroll"]
        self.assertEqual(p.deductions, Decimal("1000.00"))

    def test_regenerating_a_period_updates_in_place(self):
        emp = _production()
        self._work(emp, full=2, one_and_half=0)
        self._run(emp)
        self._run(emp)
        self.assertEqual(Payroll.objects.filter(employee=emp).count(), 1)
        self.assertEqual(SalarySlip.objects.filter(employee=emp).count(), 1)

    def test_late_detection_with_no_assigned_shift_never_penalises(self):
        _configure(
            prod_late_detection_enabled=True,
            prod_late_free_allowance=0,
            prod_late_deduction_slabs=[{"fromLates": 1, "deductionShifts": 1}],
        )
        emp = _production()
        for d in (self.START,):
            _day(emp, d, shifts="1.00", first_punch=time(23, 0))
        p = self._run(emp)["payroll"]
        self.assertEqual(p.deductions, Decimal("0.00"))


def _breakdown_for_period(emp):
    return SalarySlip.objects.get(employee=emp).breakdown_details


# ─────────────────────────────────────────────────────────────────────────────
#  Endpoints
# ─────────────────────────────────────────────────────────────────────────────


class PayrollEndpointTests(TestCase):
    def setUp(self):
        _configure(
            staff_pf_rules=[],
            staff_esi_rules=[],
            late_deduction_slabs=[],
            attendance_mode="simple",
            compensation_feature_enabled=True,
        )
        self.emp = _staff("EP_A")
        _present_all(self.emp)

    def _generate(self, body=None, **headers):
        return self.client.post(
            "/api/payroll/generate",
            body if body is not None else {"month": MONTH, "year": YEAR},
            content_type="application/json",
            **(headers or _hr()),
        )

    # ── auth ───────────────────────────────────────────────────────────────
    def test_every_payroll_endpoint_rejects_anonymous_callers(self):
        p = Payroll.objects.create(
            employee=self.emp,
            salary_mode="monthly",
            month=MONTH,
            year=YEAR,
            base_salary=1,
            gross_salary=1,
            final_salary=1,
        )
        for method, url in (
            ("get", "/api/payroll"),
            ("get", "/api/payroll/skip-check?month=2&year=2026"),
            ("post", "/api/payroll/generate"),
            ("get", f"/api/payroll/{p.id}/breakdown"),
            ("patch", f"/api/payroll/{p.id}"),
        ):
            self.assertEqual(getattr(self.client, method)(url).status_code, 401, url)

    def test_employee_tokens_cannot_touch_payroll(self):
        emp_token = {"HTTP_AUTHORIZATION": f"Bearer {sign_token({'role': 'employee', 'employeeId': self.emp.id})}"}
        p = Payroll.objects.create(
            employee=self.emp,
            salary_mode="monthly",
            month=MONTH,
            year=YEAR,
            base_salary=1,
            gross_salary=1,
            final_salary=1,
        )
        self.assertEqual(self.client.get("/api/payroll", **emp_token).status_code, 403)
        self.assertEqual(self._generate(**emp_token).status_code, 403)
        self.assertEqual(self.client.get(f"/api/payroll/{p.id}/breakdown", **emp_token).status_code, 403)
        self.assertEqual(
            self.client.patch(
                f"/api/payroll/{p.id}", {"status": "paid"}, content_type="application/json", **emp_token
            ).status_code,
            403,
        )
        p.refresh_from_db()
        self.assertEqual(p.status, "pending")

    # ── generate ───────────────────────────────────────────────────────────
    def test_generate_requires_month_and_year(self):
        self.assertEqual(self._generate({"month": 2}).status_code, 400)
        self.assertEqual(self._generate({}).status_code, 400)
        self.assertEqual(self._generate({"month": "feb", "year": 2026}).status_code, 400)

    def test_generate_creates_payroll_for_active_staff_only(self):
        _staff("EP_NOSAL", salary="0")
        inactive = _staff("EP_GONE")
        inactive.status = "resigned"
        inactive.save()
        prod = _production("EP_PROD")
        r = self._generate()
        self.assertEqual(r.status_code, 201)
        body = r.json()
        self.assertEqual(body["generated"], 1)
        self.assertEqual(body["skipped"], 1)
        self.assertIn("No Salary Amount", body["skippedDetails"][0]["reason"])
        self.assertEqual(body["skippedDetails"][0]["name"], "EP_NOSAL Staff")
        self.assertEqual(set(Payroll.objects.values_list("employee_id", flat=True)), {self.emp.id})
        self.assertFalse(Payroll.objects.filter(employee__in=[inactive, prod]).exists())

    def test_generating_twice_does_not_duplicate(self):
        self._generate()
        self._generate()
        self.assertEqual(Payroll.objects.filter(employee=self.emp).count(), 1)

    # ── skip-check ─────────────────────────────────────────────────────────
    def test_skip_check_lists_reasons_and_writes_nothing(self):
        _staff("EP_NOSAL", salary="0")
        adv = Advance.objects.create(
            employee=self.emp,
            advance_type="salary",
            amount=Decimal("1000"),
            status="approved",
            total_repaid=Decimal("0"),
            outstanding=Decimal("1000"),
        )
        AdvanceRepayment.objects.create(advance=adv, month=MONTH, year=YEAR, amount=Decimal("1000"))
        r = self.client.get(f"/api/payroll/skip-check?month={MONTH}&year={YEAR}", **_hr())
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertEqual((body["totalChecked"], body["skippedCount"]), (2, 1))
        self.assertEqual(body["skipped"][0]["employeeCode"], "EP_NOSAL")
        # Nothing persisted: no payroll, no slip, and the repayment is still pending.
        self.assertFalse(Payroll.objects.exists())
        self.assertFalse(SalarySlip.objects.exists())
        self.assertFalse(AdvanceRepayment.objects.get(advance=adv).is_processed)

    def test_skip_check_reuses_its_answer_until_a_salary_changes(self):
        # owner 2026-11-05 audit: the Payroll page asks on arrival and the dry run is a whole month's payroll per staff
        # member; the answer is kept while nothing behind the skip reasons changed, and Re-check (fresh=1) always reruns
        from . import payroll_views

        nosal = _staff("EP_NOSAL2", salary="0")
        url = f"/api/payroll/skip-check?month={MONTH}&year={YEAR}"
        real = payroll_views._dry_run_skip_reason
        with mock.patch.object(payroll_views, "_dry_run_skip_reason", side_effect=real) as engine:
            first = self.client.get(url, **_hr()).json()
            self.assertEqual(engine.call_count, 2)
            self.assertEqual(self.client.get(url, **_hr()).json(), first)
            self.assertEqual(engine.call_count, 2)  # served from the kept answer, no engine run
            self.client.get(url + "&fresh=1", **_hr())
            self.assertEqual(engine.call_count, 4)  # Re-check runs the engine again
            Employee.objects.filter(pk=nosal.pk).update(salary_amount=Decimal("15000"))
            again = self.client.get(url, **_hr()).json()
            self.assertEqual(engine.call_count, 6)  # the salary changed: worked out again at once
        self.assertEqual((first["skippedCount"], again["skippedCount"]), (1, 0))

    def test_a_second_payroll_run_while_one_is_working_is_refused(self):
        # app health audit 2026-11-05: two runs side by side could write a second monthly row for the same employee
        from . import payroll_progress

        self.assertTrue(payroll_progress.try_begin_run())  # a run is working
        try:
            r = self._generate()
            self.assertEqual(r.status_code, 409)
            self.assertFalse(Payroll.objects.exists())
        finally:
            payroll_progress.end_run()
        self.assertEqual(self._generate().status_code, 201)  # the slot is free again
        self.assertTrue(payroll_progress.try_begin_run())  # and released after that run
        payroll_progress.end_run()

    def test_skip_check_validates_its_query(self):
        self.assertEqual(self.client.get("/api/payroll/skip-check", **_hr()).status_code, 400)
        self.assertEqual(self.client.get("/api/payroll/skip-check?month=a&year=b", **_hr()).status_code, 400)

    # ── list ───────────────────────────────────────────────────────────────
    def test_list_filters(self):
        other = _staff("EP_B")
        _present_all(other, WORKING_DAYS[:12])
        self._generate()
        Payroll.objects.filter(employee=other).update(status="paid")

        def ids(qs):
            return {row["employeeId"] for row in self.client.get(f"/api/payroll?{qs}", **_hr()).json()}

        self.assertEqual(ids(""), {self.emp.id, other.id})
        self.assertEqual(ids(f"employeeId={other.id}"), {other.id})
        self.assertEqual(ids("status=paid"), {other.id})
        self.assertEqual(ids("status=pending"), {self.emp.id})
        self.assertEqual(ids(f"month={MONTH}&year={YEAR}"), {self.emp.id, other.id})
        self.assertEqual(ids("month=3&year=2026"), set())

    def test_list_rows_carry_the_export_fields(self):
        self.emp.bank_account, self.emp.bank_ifsc, self.emp.bank_name = "123", "IFSC0", "Bank"
        self.emp.save()
        self._generate()
        row = self.client.get("/api/payroll", **_hr()).json()[0]
        self.assertEqual((row["employeeCode"], row["bankAccount"], row["bankIfsc"]), ("EP_A", "123", "IFSC0"))

    def test_branch_scoped_hr_only_sees_their_own_branch(self):
        north, south = Branch.objects.create(name="North"), Branch.objects.create(name="South")
        n, s = _staff("EP_N", branch=north), _staff("EP_S", branch=south)
        for e in (n, s):
            _present_all(e)
        self._generate()
        rows = self.client.get("/api/payroll", **_hr(branch=north, super_admin=False)).json()
        self.assertEqual({r["employeeId"] for r in rows}, {n.id})
        rows = self.client.get("/api/payroll", **_hr()).json()
        self.assertEqual({r["employeeId"] for r in rows}, {n.id, s.id, self.emp.id})

    def test_branch_scoped_hr_cannot_open_or_edit_another_branchs_payroll_by_id(self):
        north, south = Branch.objects.create(name="North"), Branch.objects.create(name="South")
        s = _staff("EP_S", branch=south)
        _present_all(s)
        self._generate()
        target = Payroll.objects.get(employee=s)
        hr_north = _hr(branch=north, super_admin=False)
        self.assertEqual(self.client.get(f"/api/payroll/{target.id}/breakdown", **hr_north).status_code, 404)
        r = self.client.patch(
            f"/api/payroll/{target.id}", {"bonus": 99999}, content_type="application/json", **hr_north
        )
        self.assertEqual(r.status_code, 404)
        target.refresh_from_db()
        self.assertEqual(target.bonus, Decimal("0.00"))

    # ── detail / breakdown ─────────────────────────────────────────────────
    def test_patch_recomputes_final_salary_from_bonus_and_deductions(self):
        self._generate()
        p = Payroll.objects.get(employee=self.emp)
        Payroll.objects.filter(pk=p.pk).update(bonus=1500)  # set before the Excess tab (2026-11-20): only re-sent below
        r = self.client.patch(
            f"/api/payroll/{p.id}",
            {"bonus": 1500, "deductions": 500, "status": "paid"},
            content_type="application/json",
            **_hr(),
        )
        self.assertEqual(r.status_code, 200)
        p.refresh_from_db()
        self.assertEqual((p.status, p.bonus, p.deductions), ("paid", Decimal("1500.00"), Decimal("500.00")))
        self.assertEqual(p.final_salary, Decimal("25000.00"))  # 24000 + 1500 - 500

    def test_patch_unknown_payroll_is_404(self):
        r = self.client.patch("/api/payroll/999999", {"status": "paid"}, content_type="application/json", **_hr())
        self.assertEqual(r.status_code, 404)

    def test_marking_paid_must_not_change_the_net_when_there_is_ot(self):
        # Fixed 2026-10-31 (was a known defect): PATCH recomputed final_salary as gross + bonus - deductions, leaving
        # OT out, so merely marking a payroll "paid" removed the employee's overtime pay. It now keeps OT.
        OvertimeRecord.objects.create(
            employee=self.emp,
            date=date(2026, 2, 2),
            last_punch_out=time(20, 0),
            ot_minutes=120,
            status=OvertimeRecord.STATUS_ANNOUNCED,
            compensation_type=OvertimeRecord.TYPE_PAY,
        )
        self._generate()
        p = Payroll.objects.get(employee=self.emp)
        self.assertEqual(p.final_salary, Decimal("25000.00"))
        self.client.patch(f"/api/payroll/{p.id}", {"status": "paid"}, content_type="application/json", **_hr())
        p.refresh_from_db()
        self.assertEqual(p.final_salary, Decimal("25000.00"))

    def test_breakdown_returns_the_stored_day_by_day_slip(self):
        self._generate()
        p = Payroll.objects.get(employee=self.emp)
        r = self.client.get(f"/api/payroll/{p.id}/breakdown", **_hr())
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertEqual(body["employee"]["code"], "EP_A")
        self.assertEqual(body["summary"]["netSalary"], 24000.0)
        self.assertEqual(len(body["breakdown"]["days"]), 24)

    def test_breakdown_unknown_payroll_is_404(self):
        self.assertEqual(self.client.get("/api/payroll/999999/breakdown", **_hr()).status_code, 404)
