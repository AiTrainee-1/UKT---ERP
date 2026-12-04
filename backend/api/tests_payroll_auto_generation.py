"""Automatic Payroll Generation (owner 2026-12-03; Staff Payroll -> Payroll -> Rules): which months a run works out (the
current month, and the previous one until it is confirmed), when the daily run is due (India time, once a day), what a
run does (the same engine as Generate: Hold, New Joiners, Not Included, skipped employees; never a confirmed / finalized /
paid month, never confirms or pays), the run slot, the history, and the endpoints' rights.

Run via: python manage.py test api.tests_payroll_auto_generation
"""

import json
from datetime import date, datetime, time, timedelta, timezone as dt_timezone
from decimal import Decimal
from unittest import mock

from django.test import TestCase, override_settings
from django.utils import timezone

from . import payroll_auto_generation as auto
from . import payroll_progress
from .attendance_final import _holiday_dates_for_month
from .clock import FACTORY_TZ
from .jwt_utils import sign_token
from .models import (
    AttendanceDayRecord,
    AuditLog,
    Branch,
    Employee,
    HRUser,
    Payroll,
    PayrollAutoGeneration,
    PayrollAutoGenerationRun,
    PayrollMonthClose,
    PayrollMonthConfirm,
    PayrollSettings,
    Role,
    StaffPayrollStanding,
)
from .payroll_views import _build_working_days, _generate_staff_payroll

Run = PayrollAutoGenerationRun
# a run "on" 10 October 2026: the previous month is September, the current one October (both in the past, fully computed)
TODAY = date(2026, 10, 10)
PREV, CUR = (9, 2026), (10, 2026)
URL = "/api/payroll/auto-generation"


def _hdr(user: HRUser) -> dict:
    return {"HTTP_AUTHORIZATION": f"Bearer {sign_token({'role': 'hr', 'hrUserId': user.id})}"}


def _ist(y, mo, d, h, mi) -> datetime:
    return datetime(y, mo, d, h, mi, tzinfo=FACTORY_TZ)


def _sync_launch(job, name):
    """payroll_auto_generation.launch in tests: the Run now job runs at once, inside the test's transaction."""
    job()


def _row(**fields) -> PayrollAutoGeneration:
    row, _ = PayrollAutoGeneration.objects.get_or_create(pk=1)
    for k, v in fields.items():
        setattr(row, k, v)
    row.save()
    return row


def _untouched() -> bool:
    """The settings as shipped: no row yet, or the row migration 0212 made (off, 23:30, never saved nor run)."""
    row = PayrollAutoGeneration.objects.filter(pk=1).first()
    return row is None or (
        not row.enabled and row.run_at == time(23, 30) and not row.updated_by and row.last_run_date is None
    )


def _confirm(month, year):
    PayrollMonthConfirm.objects.create(month=month, year=year, confirmed_at=timezone.now(), confirmed_by="HR")


def _finalize(month, year, paid=False):
    now = timezone.now()
    PayrollMonthClose.objects.create(
        month=month, year=year, finalized_at=now, finalized_by="HR", paid_at=now if paid else None
    )


class SlotFree:
    """Every test starts and ends with the payroll run slot free (a failed assertion must not leave it held)."""

    def setUp(self):
        super().setUp()
        payroll_progress.end_run()
        self.addCleanup(payroll_progress.end_run)


# ─────────────────────────────────────────────────────────────────────────────
#  Which months
# ─────────────────────────────────────────────────────────────────────────────


class MonthsToRunTests(SlotFree, TestCase):
    def test_previous_and_current_month_when_both_are_open(self):
        months = auto.months_to_run(TODAY)
        self.assertEqual([(m["month"], m["year"]) for m in months], [PREV, CUR])
        self.assertEqual([m["willGenerate"] for m in months], [True, True])
        self.assertEqual(months[0]["label"], "September 2026")
        self.assertIn("until September 2026 is confirmed", months[0]["reason"])

    def test_january_looks_back_at_december_of_the_year_before(self):
        months = auto.months_to_run(date(2027, 1, 5))
        self.assertEqual([(m["month"], m["year"]) for m in months], [(12, 2026), (1, 2027)])

    def test_a_confirmed_previous_month_is_left_alone(self):
        _confirm(*PREV)
        prev, cur = auto.months_to_run(TODAY)
        self.assertFalse(prev["willGenerate"])
        self.assertIn("is confirmed", prev["reason"])
        self.assertTrue(cur["willGenerate"])

    def test_a_finalized_or_paid_previous_month_is_left_alone(self):
        _finalize(*PREV)
        self.assertIn("finalized", auto.months_to_run(TODAY)[0]["reason"])
        PayrollMonthClose.objects.filter(month=PREV[0], year=PREV[1]).update(paid_at=timezone.now())
        prev = auto.months_to_run(TODAY)[0]
        self.assertFalse(prev["willGenerate"])
        self.assertIn("is paid", prev["reason"])

    def test_a_frozen_current_month_is_left_alone_too(self):
        _confirm(*CUR)
        prev, cur = auto.months_to_run(TODAY)
        self.assertTrue(prev["willGenerate"])
        self.assertFalse(cur["willGenerate"])


# ─────────────────────────────────────────────────────────────────────────────
#  When
# ─────────────────────────────────────────────────────────────────────────────


class DueTests(SlotFree, TestCase):
    def test_never_due_while_switched_off_or_without_a_settings_row(self):
        self.assertFalse(auto.due(None))
        self.assertFalse(auto.due(PayrollAutoGeneration(enabled=False, run_at=time(0, 0))))

    def test_due_from_the_time_of_day_in_india_once_a_day(self):
        row = PayrollAutoGeneration(enabled=True, run_at=time(23, 30))
        self.assertFalse(auto.due(row, _ist(2026, 12, 3, 23, 29)))
        self.assertTrue(auto.due(row, _ist(2026, 12, 3, 23, 30)))
        self.assertTrue(auto.due(row, _ist(2026, 12, 3, 23, 59)))
        row.last_run_date = date(2026, 12, 3)
        self.assertFalse(auto.due(row, _ist(2026, 12, 3, 23, 45)))  # already ran today
        self.assertFalse(auto.due(row, _ist(2026, 12, 4, 9, 0)))  # tomorrow, before the time
        self.assertTrue(auto.due(row, _ist(2026, 12, 4, 23, 30)))

    def test_the_time_is_read_in_india_whatever_the_server_clock(self):
        row = PayrollAutoGeneration(enabled=True, run_at=time(23, 30))
        # 17:55 UTC = 23:25 IST (not yet); 18:00 UTC = 23:30 IST (due)
        self.assertFalse(auto.due(row, datetime(2026, 12, 3, 17, 55, tzinfo=dt_timezone.utc)))
        self.assertTrue(auto.due(row, datetime(2026, 12, 3, 18, 0, tzinfo=dt_timezone.utc)))
        # 19:00 UTC on the 3rd is already 00:30 on the 4th in India: a new day, before the time
        row.last_run_date = date(2026, 12, 3)
        self.assertFalse(auto.due(row, datetime(2026, 12, 3, 19, 0, tzinfo=dt_timezone.utc)))
        # a run at 06:00 IST: 00:30 UTC on the 4th is 06:00 IST on the 4th
        early = PayrollAutoGeneration(enabled=True, run_at=time(6, 0), last_run_date=date(2026, 12, 3))
        self.assertTrue(auto.due(early, datetime(2026, 12, 4, 0, 30, tzinfo=dt_timezone.utc)))

    def test_next_run(self):
        row = PayrollAutoGeneration(enabled=False, run_at=time(23, 30))
        self.assertIsNone(auto.next_run_at(row, _ist(2026, 12, 3, 10, 0)))
        row.enabled = True
        self.assertEqual(auto.next_run_at(row, _ist(2026, 12, 3, 10, 0)), _ist(2026, 12, 3, 23, 30))
        row.last_run_date = date(2026, 12, 3)
        self.assertEqual(auto.next_run_at(row, _ist(2026, 12, 3, 23, 40)), _ist(2026, 12, 4, 23, 30))

    def test_turning_it_on_after_the_time_has_passed_starts_tomorrow_not_now(self):
        row, _, changes = auto.save_settings(True, time(9, 0), "HR", now=_ist(2026, 12, 3, 15, 0))
        self.assertEqual(changes, ["switched on", "daily time 23:30 -> 09:00"])
        self.assertEqual(row.last_run_date, date(2026, 12, 3))
        self.assertFalse(auto.due(row, _ist(2026, 12, 3, 15, 1)))
        self.assertEqual(auto.next_run_at(row, _ist(2026, 12, 3, 15, 1)), _ist(2026, 12, 4, 9, 0))

    def test_a_later_time_today_still_runs_today(self):
        row, _, _ = auto.save_settings(True, time(23, 0), "HR", now=_ist(2026, 12, 3, 15, 0))
        self.assertIsNone(row.last_run_date)
        self.assertTrue(auto.due(row, _ist(2026, 12, 3, 23, 0)))

    def test_saving_the_same_values_changes_nothing(self):
        _row(enabled=True, run_at=time(23, 30))
        _, _, changes = auto.save_settings(True, time(23, 30), "HR", now=_ist(2026, 12, 3, 23, 45))
        self.assertEqual(changes, [])
        self.assertIsNone(PayrollAutoGeneration.objects.get(pk=1).last_run_date)


# ─────────────────────────────────────────────────────────────────────────────
#  A run
# ─────────────────────────────────────────────────────────────────────────────


class RunBase(SlotFree, TestCase):
    @classmethod
    def setUpTestData(cls):
        ps = PayrollSettings.get()
        ps.staff_pf_rules, ps.staff_esi_rules, ps.attendance_mode = [], [], "simple"
        ps.late_deduction_slabs = []
        ps.save()
        cls.ho = Branch.objects.create(name="AG Head Office", code="AGHO", is_head_office=True)

    def setUp(self):
        super().setUp()
        self.addCleanup(_holiday_dates_for_month.cache_clear)

    def staff(self, code, salary="30000.00", status="active", employment_type="staff", **kw):
        emp = Employee.objects.create(
            employee_code=code,
            first_name=code,
            last_name="Worker",
            employment_type=employment_type,
            status=status,
            salary_type="monthly",
            salary_amount=Decimal(salary) if salary is not None else None,
            branch=self.ho,
            **kw,
        )
        for month, year in (PREV, CUR):
            for d in _build_working_days(month, year, False, set()):
                AttendanceDayRecord.objects.create(
                    employee=emp, date=d, status="present", shifts_earned=Decimal("1.00"), source="manual"
                )
        return emp

    def rows(self, month_year) -> dict:
        month, year = month_year
        return {
            p.employee.employee_code: p
            for p in Payroll.objects.select_related("employee").filter(month=month, year=year, week_number=None)
        }

    def auto_run(self, trigger=Run.TRIGGER_SCHEDULE, actor=auto.AUTO_BY) -> Run:
        return auto.run(trigger, actor, today=TODAY)


class RunTests(RunBase):
    def test_both_open_months_are_worked_out_for_active_staff_only(self):
        self.staff("AG_ASHA")
        self.staff("AG_RAVI", "24000.00")
        self.staff("AG_GONE", status="inactive")  # Not Included
        self.staff("AG_PROD", employment_type="production")
        run = self.auto_run()
        self.assertEqual(run.status, Run.STATUS_SUCCESS, run.message)
        self.assertEqual(set(self.rows(PREV)), {"AG_ASHA", "AG_RAVI"})
        self.assertEqual(set(self.rows(CUR)), {"AG_ASHA", "AG_RAVI"})
        self.assertEqual((run.generated, run.skipped), (4, 0))
        self.assertEqual(
            [(m["month"], m["action"], m["generated"]) for m in run.months], [(9, "generated", 2), (10, "generated", 2)]
        )
        self.assertIsNotNone(run.finished_at)
        self.assertEqual(run.trigger, Run.TRIGGER_SCHEDULE)

    def test_the_figures_are_those_of_a_manual_generate(self):
        emp = self.staff("AG_SAME")
        self.auto_run()
        auto_row = self.rows(CUR)["AG_SAME"]
        manual = _generate_staff_payroll(emp, *CUR)["payroll"]
        self.assertEqual(manual.pk, auto_row.pk)  # worked out again, never a second row
        self.assertEqual((manual.gross_salary, manual.final_salary), (auto_row.gross_salary, auto_row.final_salary))

    def test_a_confirmed_month_is_never_touched(self):
        emp = self.staff("AG_KEEP")
        _generate_staff_payroll(emp, *PREV)
        before = self.rows(PREV)["AG_KEEP"]
        stamp, figures = before.updated_at, (before.gross_salary, before.final_salary)
        _confirm(*PREV)
        # the salary changes after the month was confirmed: a run must not price September again
        Employee.objects.filter(pk=emp.pk).update(salary_amount=Decimal("90000.00"))
        run = self.auto_run()
        after = self.rows(PREV)["AG_KEEP"]
        self.assertEqual((after.updated_at, after.gross_salary, after.final_salary), (stamp, *figures))
        prev, cur = run.months
        self.assertEqual(prev["action"], "skipped")
        self.assertIn("confirmed", prev["reason"])
        self.assertEqual(cur["action"], "generated")
        self.assertIn("AG_KEEP", self.rows(CUR))
        self.assertEqual(run.status, Run.STATUS_SUCCESS)

    def test_a_finalized_or_paid_month_is_never_touched(self):
        emp = self.staff("AG_LOCK")
        _generate_staff_payroll(emp, *PREV)
        _generate_staff_payroll(emp, *CUR)
        stamps = {
            k: p.updated_at for k, p in (("prev", self.rows(PREV)["AG_LOCK"]), ("cur", self.rows(CUR)["AG_LOCK"]))
        }
        _finalize(*PREV, paid=True)
        _finalize(*CUR)
        run = self.auto_run()
        self.assertEqual(run.status, Run.STATUS_SKIPPED)
        self.assertIn("Nothing to work out", run.message)
        self.assertEqual(self.rows(PREV)["AG_LOCK"].updated_at, stamps["prev"])
        self.assertEqual(self.rows(CUR)["AG_LOCK"].updated_at, stamps["cur"])
        self.assertEqual([m["action"] for m in run.months], ["skipped", "skipped"])
        self.assertEqual(run.generated, 0)

    def test_it_never_confirms_finalizes_clears_or_pays(self):
        self.staff("AG_DRAFT")
        self.auto_run()
        self.assertFalse(PayrollMonthConfirm.objects.exists())
        self.assertFalse(PayrollMonthClose.objects.exists())
        for p in Payroll.objects.all():
            self.assertEqual(p.status, Payroll.STATUS_PENDING)
            self.assertNotEqual(p.payment_status, Payroll.PAYMENT_PAID)

    def test_employees_the_engine_skips_make_a_partial_run_with_their_reasons(self):
        self.staff("AG_OK")
        self.staff("AG_NOSAL", salary="0")
        run = self.auto_run()
        self.assertEqual(run.status, Run.STATUS_PARTIAL)
        self.assertEqual((run.generated, run.skipped), (2, 2))
        detail = run.months[1]["skippedDetails"][0]
        self.assertEqual(detail["employeeCode"], "AG_NOSAL")
        self.assertIn("No Salary Amount", detail["reason"])
        self.assertIn("1 skipped", run.message)

    def test_hold_and_new_joiners_are_kept_as_the_engine_keeps_them(self):
        with override_settings(PAYROLL_STANDING_DEFAULT_ADDED=False):
            added = self.staff("AG_ADDED")
            StaffPayrollStanding.objects.create(employee=added, added_at=timezone.now())
            self.staff("AG_NEW")  # no standing row: not added to the regular payroll yet (New Joiners)
            held = self.staff("AG_HELD")
            StaffPayrollStanding.objects.create(
                employee=held, added_at=timezone.now(), hold=True, hold_from=date(*CUR[::-1], 1)
            )
            run = self.auto_run()
        self.assertIn(run.status, (Run.STATUS_SUCCESS, Run.STATUS_PARTIAL))
        cur, prev = self.rows(CUR), self.rows(PREV)
        self.assertFalse(cur["AG_ADDED"].new_joiner_parked or cur["AG_ADDED"].on_hold)
        self.assertTrue(cur["AG_NEW"].new_joiner_parked)
        self.assertTrue(cur["AG_HELD"].on_hold)
        self.assertFalse(prev["AG_HELD"].on_hold)  # the hold starts in October

    def test_a_run_while_another_payroll_run_works_is_recorded_as_skipped(self):
        self.staff("AG_BUSY")
        self.assertTrue(payroll_progress.try_begin_run())
        run = self.auto_run()
        self.assertEqual(run.status, Run.STATUS_SKIPPED)
        self.assertIn(auto.BUSY_REASON, run.message)
        self.assertFalse(Payroll.objects.exists())
        payroll_progress.end_run()
        # and a run gives the slot back when it is done
        self.assertEqual(self.auto_run().status, Run.STATUS_SUCCESS)
        self.assertTrue(payroll_progress.try_begin_run())

    def test_a_failure_is_recorded_and_the_slot_given_back(self):
        self.staff("AG_FAIL")
        with (
            mock.patch("api.payroll_views.run_staff_generation", side_effect=RuntimeError("disk full")),
            self.assertLogs("api.payroll_auto_generation", level="ERROR"),
        ):
            run = self.auto_run()
        self.assertEqual(run.status, Run.STATUS_FAILED)
        self.assertIn("disk full", run.error)
        self.assertTrue(payroll_progress.try_begin_run())
        payroll_progress.end_run()
        row = PayrollAutoGeneration.objects.get(pk=1)
        self.assertIsNotNone(row.last_run_at)
        self.assertIsNone(row.last_success_at)

    def test_the_last_run_and_last_successful_run_are_stamped_and_logged(self):
        self.staff("AG_LOG")
        run = self.auto_run()
        row = PayrollAutoGeneration.objects.get(pk=1)
        self.assertEqual(row.last_run_at, run.finished_at)
        self.assertEqual(row.last_success_at, run.finished_at)
        line = AuditLog.objects.filter(module="payroll", record_id=run.pk).latest("id")
        self.assertTrue(line.record_description.startswith("Automatic payroll generation (scheduled)"))
        self.assertEqual(line.user_name, auto.AUTO_BY)

    def test_the_manual_generate_endpoint_still_answers_as_before(self):
        self.staff("AG_MANUAL")
        admin = HRUser.objects.create(username="ag_manual_admin", password_hash="x", is_super_admin=True)
        r = self.client.post(
            "/api/payroll/generate",
            data=json.dumps({"month": CUR[0], "year": CUR[1]}),
            content_type="application/json",
            **_hdr(admin),
        )
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual((r.json()["generated"], r.json()["skipped"]), (1, 0))
        self.assertEqual(payroll_progress.snapshot()["stage"], "completed")
        _confirm(*CUR)
        r = self.client.post(
            "/api/payroll/generate",
            data=json.dumps({"month": CUR[0], "year": CUR[1]}),
            content_type="application/json",
            **_hdr(admin),
        )
        self.assertEqual(r.status_code, 409)


class ScheduledTickTests(RunBase):
    def test_nothing_happens_while_switched_off_and_nothing_is_written(self):
        PayrollAutoGeneration.objects.filter(pk=1).delete()
        self.assertIsNone(auto.scheduled_tick(_ist(2026, 10, 10, 23, 45)))
        self.assertFalse(PayrollAutoGeneration.objects.exists())
        _row(enabled=False)
        self.assertIsNone(auto.scheduled_tick(_ist(2026, 10, 10, 23, 45)))
        self.assertFalse(Run.objects.exists())

    def test_once_a_day_at_the_time(self):
        self.staff("AG_TICK")
        _row(enabled=True, run_at=time(23, 30))
        self.assertIsNone(auto.scheduled_tick(_ist(2026, 10, 10, 23, 29)))
        run = auto.scheduled_tick(_ist(2026, 10, 10, 23, 30))
        self.assertIsNotNone(run)
        self.assertEqual(run.trigger, Run.TRIGGER_SCHEDULE)
        self.assertEqual([(m["month"], m["year"]) for m in run.months], [PREV, CUR])  # the day it ran on
        self.assertEqual(PayrollAutoGeneration.objects.get(pk=1).last_run_date, date(2026, 10, 10))
        # the next checks of the same day do nothing, the next day runs again
        self.assertIsNone(auto.scheduled_tick(_ist(2026, 10, 10, 23, 31)))
        self.assertIsNone(auto.scheduled_tick(_ist(2026, 10, 11, 8, 0)))
        self.assertEqual(Run.objects.count(), 1)
        self.assertIsNotNone(auto.scheduled_tick(_ist(2026, 10, 11, 23, 30)))
        self.assertEqual(Run.objects.count(), 2)

    def test_a_day_already_claimed_by_another_process_is_not_run_again(self):
        # another process claimed today between this check's read (which still saw the run as due) and its claim
        _row(enabled=True, run_at=time(23, 30), last_run_date=date(2026, 10, 10))
        with mock.patch.object(auto, "due", return_value=True):
            self.assertIsNone(auto.scheduled_tick(_ist(2026, 10, 10, 23, 30)))
        self.assertFalse(Run.objects.exists())

    def test_a_stale_running_run_is_closed_as_failed(self):
        old = Run.objects.create(status=Run.STATUS_RUNNING, started_at=timezone.now() - timedelta(hours=3))
        fresh = Run.objects.create(status=Run.STATUS_RUNNING, started_at=timezone.now())
        self.assertEqual(auto.expire_stale(), 1)
        old.refresh_from_db()
        fresh.refresh_from_db()
        self.assertEqual((old.status, fresh.status), (Run.STATUS_FAILED, Run.STATUS_RUNNING))
        self.assertIn("server stopped", old.error)


# ─────────────────────────────────────────────────────────────────────────────
#  The endpoints
# ─────────────────────────────────────────────────────────────────────────────


class EndpointTests(SlotFree, TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.unit = Branch.objects.create(name="AG Unit", code="AGU1")
        cls.admin = HRUser.objects.create(username="ag_admin", password_hash="x", is_super_admin=True)
        editor = Role.objects.create(name="AG Payroll editor", permissions={"payroll": "edit"})
        viewer = Role.objects.create(name="AG Payroll viewer", permissions={"payroll": "view"})
        rules_view = Role.objects.create(
            name="AG Payroll editor, rules view", permissions={"payroll": "edit", "payroll.rules": "view"}
        )
        cls.editor = HRUser.objects.create(username="ag_editor", password_hash="x", role=editor)
        cls.unit_editor = HRUser.objects.create(username="ag_unit", password_hash="x", role=editor, branch=cls.unit)
        cls.viewer = HRUser.objects.create(username="ag_viewer", password_hash="x", role=viewer)
        cls.rules_viewer = HRUser.objects.create(username="ag_rules_viewer", password_hash="x", role=rules_view)

    def setUp(self):
        super().setUp()
        patcher = mock.patch.object(auto, "launch", side_effect=_sync_launch)
        patcher.start()
        self.addCleanup(patcher.stop)

    def get(self, url, user=None):
        return self.client.get(url, **_hdr(user or self.admin))

    def put(self, body, user=None):
        return self.client.put(URL, data=json.dumps(body), content_type="application/json", **_hdr(user or self.admin))

    def post(self, url, user=None):
        return self.client.post(url, data="{}", content_type="application/json", **_hdr(user or self.admin))

    def test_get_shows_the_defaults_and_writes_nothing(self):
        r = self.get(URL)
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        for key in (
            "enabled",
            "runAt",
            "timezone",
            "updatedAt",
            "updatedBy",
            "lastRunAt",
            "lastSuccessAt",
            "nextRunAt",
            "months",
            "canEdit",
        ):
            self.assertIn(key, body)
        self.assertEqual((body["enabled"], body["runAt"], body["timezone"]), (False, "23:30", "Asia/Kolkata"))
        self.assertIsNone(body["nextRunAt"])
        self.assertTrue(body["canEdit"])
        self.assertEqual(len(body["months"]), 2)
        self.assertEqual(set(body["months"][0]), {"month", "year", "label", "willGenerate", "reason"})
        self.assertTrue(_untouched())

    def test_put_saves_logs_and_answers_the_same_shape(self):
        r = self.put({"enabled": True, "runAt": "22:15"}, self.editor)
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual((body["enabled"], body["runAt"]), (True, "22:15"))
        self.assertIsNotNone(body["nextRunAt"])
        self.assertEqual(body["updatedBy"], "HR")
        row = PayrollAutoGeneration.objects.get(pk=1)
        self.assertEqual((row.enabled, row.run_at), (True, time(22, 15)))
        line = AuditLog.objects.filter(module="payroll").latest("id")
        self.assertIn("Automatic payroll generation: switched on; daily time 23:30 -> 22:15", line.record_description)
        r = self.put({"enabled": False})
        self.assertEqual(r.json()["enabled"], False)
        self.assertIsNone(r.json()["nextRunAt"])

    def test_put_validates(self):
        for body in ({}, {"runAt": "25:00"}, {"runAt": "7:30"}, {"runAt": 730}, {"enabled": "yes"}):
            r = self.put(body)
            self.assertEqual(r.status_code, 400, body)
        self.assertTrue(_untouched())

    def test_view_only_and_unit_logins_may_look_but_not_change_or_run(self):
        for user in (self.viewer, self.unit_editor, self.rules_viewer):
            r = self.get(URL, user)
            self.assertEqual(r.status_code, 200, r.content)
            self.assertFalse(r.json()["canEdit"], user.username)
            self.assertEqual(self.put({"enabled": True}, user).status_code, 403, user.username)
            self.assertEqual(self.post(f"{URL}/run-now", user).status_code, 403, user.username)
            self.assertEqual(self.get(f"{URL}/runs", user).status_code, 200, user.username)
        self.assertTrue(_untouched())
        self.assertFalse(Run.objects.exists())

    def test_run_now_runs_in_the_background_and_lands_in_the_history(self):
        r = self.post(f"{URL}/run-now", self.editor)
        self.assertEqual(r.status_code, 202, r.content)
        body = r.json()
        self.assertEqual((body["trigger"], body["triggerLabel"], body["runBy"]), ("manual", "Run now", "HR"))
        self.assertIn(body["status"], ("success", "partial"))
        self.assertEqual(len(body["months"]), 2)
        self.assertTrue(payroll_progress.try_begin_run())  # the background job gave the slot back
        payroll_progress.end_run()
        r = self.get(f"{URL}/runs")
        self.assertEqual(r.status_code, 200)
        page = r.json()
        self.assertEqual((page["total"], page["page"], page["pageSize"]), (1, 1, 10))
        self.assertEqual(page["items"][0]["id"], body["id"])
        config = self.get(URL).json()
        self.assertIsNotNone(config["lastRunAt"])
        self.assertEqual(config["lastRun"]["id"], body["id"])
        self.assertFalse(config["running"])

    def test_run_now_is_refused_while_a_payroll_run_works(self):
        self.assertTrue(payroll_progress.try_begin_run())
        r = self.post(f"{URL}/run-now")
        self.assertEqual(r.status_code, 409)
        self.assertFalse(Run.objects.exists())
        payroll_progress.end_run()

    def test_the_history_pages_newest_first(self):
        now = timezone.now()
        for i in range(12):
            Run.objects.create(
                status=Run.STATUS_SUCCESS, started_at=now - timedelta(days=i), finished_at=now - timedelta(days=i)
            )
        first = self.get(f"{URL}/runs?page=1&pageSize=5").json()
        self.assertEqual((first["total"], first["pageSize"], len(first["items"])), (12, 5, 5))
        self.assertEqual(first["items"][0]["startedAt"], now.isoformat())
        last = self.get(f"{URL}/runs?page=9&pageSize=5").json()
        self.assertEqual((last["page"], len(last["items"])), (3, 2))
        self.assertEqual(self.get(f"{URL}/runs?page=x").status_code, 400)


# ─────────────────────────────────────────────────────────────────────────────
#  The Rules page's own rules (GET /api/payroll/rules -> policies)
# ─────────────────────────────────────────────────────────────────────────────


class RulesPoliciesTests(SlotFree, TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = HRUser.objects.create(username="ag_rules_admin", password_hash="x", is_super_admin=True)

    def test_staff_rules_carry_the_pages_own_groups_with_their_current_values(self):
        r = self.client.get("/api/payroll/rules?month=10&year=2026", **_hdr(self.admin))
        self.assertEqual(r.status_code, 200, r.content[:300])
        groups = {g["key"]: g for g in r.json()["policies"]}
        self.assertEqual(
            list(groups),
            ["eligibility", "workflow", "pay_days", "early_exit", "leave", "advances", "excess", "rounding"],
        )
        items = {i["key"]: i for g in groups.values() for i in g["items"]}
        # October 2026: 31 days, 4 Sundays
        self.assertEqual(items["company_month_days"]["value"], "27 days in October 2026")
        self.assertEqual(items["per_day_salary"]["value"], "Monthly salary / 27")
        self.assertEqual(items["holidays"]["pagePath"], "/hr/leave?tab=holidays")
        self.assertEqual(items["salary_advance_limit"]["settingsPath"], "/hr/settings?tab=settlement#sl-sa-amount")
        self.assertTrue(items["early_out_half_day"]["settingsPath"].startswith("/hr/settings?tab=attendance#"))
        for item in items.values():
            self.assertTrue(item["value"], item["key"])

    def test_production_rules_have_none(self):
        r = self.client.get(
            "/api/payroll/production/rules?cycle=weekly&periodStart=2026-10-05&periodEnd=2026-10-11", **_hdr(self.admin)
        )
        self.assertEqual(r.status_code, 200, r.content[:300])
        self.assertNotIn("policies", r.json())
