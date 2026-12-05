"""production_day_notes (2026-12-05, payroll 31307): the engine's own sentence per production day for the payroll details
page, the punch an odd day leaves without a partner, and the "missing punch" issue for it."""

from datetime import date, time
from decimal import Decimal

from django.test import TestCase

from .models import AttendanceLog, Employee, ProductionShiftConfig
from .production_day_notes import day_workings, unpaired_punch_issues

FRI = date(2026, 11, 27)
SAT = date(2026, 11, 28)


class _Emitter:
    def __init__(self):
        self.items = []

    def add(self, code, detail, *, day=None, facts=None, **_kw):
        self.items.append({"code": code, "detail": detail, "date": day, "facts": facts})


class DayWorkingsTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        config = ProductionShiftConfig.get()
        config.rules_enabled = True
        config.rules_effective_from = date(2026, 1, 1)
        config.save()
        cls.emp = Employee.objects.create(
            employee_code="99001",
            first_name="Govind",
            last_name="Test",
            employment_type="production",
            salary_per_shift=Decimal("500"),
        )
        for d, punches in (
            (FRI, ("08:30:39", "12:45:22", "13:25:07", "17:56:21", "22:33:06")),
            (SAT, ("08:25:39", "12:45:00", "13:30:00", "20:00:37")),
        ):
            for p in punches:
                AttendanceLog.objects.create(
                    employee=cls.emp, date=d, punch_time=time.fromisoformat(p), punch_type="IN", source="biometric"
                )

    def test_an_odd_day_keeps_its_first_and_last_punch_and_names_the_unpaired_one(self):
        w = day_workings(self.emp, FRI, SAT)
        fri = w[FRI.isoformat()]
        self.assertEqual((fri["unpaired"], fri["punches"]), ("17:56", 5))
        self.assertEqual(fri["pairs"], ["08:30-12:45", "13:25-22:33"])
        self.assertIn("the punch 17:56 has no pair and is ignored", fri["note"])
        sat = w[SAT.isoformat()]
        self.assertIsNone(sat["unpaired"])
        self.assertEqual(sat["punches"], 4)

    def test_the_odd_day_raises_a_missing_punch_issue_and_the_even_day_none(self):
        em = _Emitter()
        unpaired_punch_issues(em, day_workings(self.emp, FRI, SAT), {FRI.isoformat(), SAT.isoformat()})
        self.assertEqual([(i["code"], i["date"]) for i in em.items], [("missing_punch", FRI.isoformat())])
        self.assertIn("17:56 has no partner", em.items[0]["detail"])
        self.assertIn("08:30-12:45 and 13:25-22:33 was paid", em.items[0]["detail"])

    def test_a_day_not_listed_on_the_payroll_raises_nothing_and_staff_get_no_workings(self):
        em = _Emitter()
        unpaired_punch_issues(em, day_workings(self.emp, FRI, SAT), {SAT.isoformat()})
        self.assertEqual(em.items, [])
        staff = Employee.objects.create(
            employee_code="99002", first_name="S", last_name="T", employment_type="staff", salary_amount=Decimal("1")
        )
        self.assertEqual(day_workings(staff, FRI, SAT), {})

    def test_nothing_is_written(self):
        before = (AttendanceLog.objects.count(), ProductionShiftConfig.objects.count())
        day_workings(self.emp, FRI, SAT)
        self.assertEqual((AttendanceLog.objects.count(), ProductionShiftConfig.objects.count()), before)
