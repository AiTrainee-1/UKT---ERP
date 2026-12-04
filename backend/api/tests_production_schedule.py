"""
The production pay-cycle SCHEDULE (owner 2026-12-03, production_schedule.py): a cycle's period rule can be changed until a
period is finalized, and the periods realign after the last finalized / paid day without overlaps, unintended gaps or
duplicate payrolls, never touching finalized or paid records. Each cycle is independent; manual, no-period and automatic
generation follow one helper. Built from the 19 scenarios of the read-only analysis (2026-12-03).

Calendar (2026): Mondays 2, 9, 16, 23, 30 Nov and 7, 14 Dec; Tuesday weeks start 17, 24 Nov, 1, 8 Dec. "Today" is Thursday
10 December unless a class says otherwise. Every worker earns 1 shift a day at Rs 500, so N paid days are N x 500.

Run via: DATABASE_URL= DB_TEST_NAME=test_uktex_<you> python manage.py test api.tests_production_schedule --keepdb
"""

import copy
from datetime import date, datetime, time
from decimal import Decimal
from unittest.mock import patch

from django.test import SimpleTestCase, TestCase
from django.utils import timezone

from . import payroll_auto_generation as auto
from . import payroll_progress
from . import production_period_workflow as wf
from . import production_schedule as sched
from .clock import FACTORY_TZ
from .models import (
    AuditLog,
    Branch,
    BranchSettingsOverride,
    Payroll,
    PayrollAutoGeneration,
    PayrollAutoGenerationRun,
    PayrollExcessEntry,
    PayrollExcessHistory,
    PayrollSettings,
    ProductionPeriodClose,
    Role,
    SalarySlip,
)
from .production_coverage import parse_ranges
from .production_cycles import cycle_config
from .production_period import resolve_cycle_period
from .tests_production_cycles import _hr, _settings, _shifts, _worker
from .tests_production_period_workflow import WorkflowTestCase
from .user_settings import settings_for_employee

D = date
GEN = "/api/payroll/production/generate"
SETTINGS = "/api/payroll-settings"
PERIODS = "/api/payroll/production/periods"
NEXT = "/api/payroll/production/next-period"
STATUS = "/api/payroll/production/period-status"
SCHEDULE = "/api/payroll/production/schedule"
PREVIEW = "/api/payroll/production/schedule/preview"
RESET = "/api/payroll/production/schedule/reset"
REMOVE = "/api/payroll/production/schedule/remove"
REMOVE_PREVIEW = "/api/payroll/production/schedule/remove-preview"
RATE = Decimal("500")

BASE = {
    "weekly": {"weekStart": "monday"},
    "biweekly": {"weekStart": "monday", "anchorDate": "2026-11-02"},
    "monthly": {"weekStart": "monday", "anchorDate": "2026-11-02"},
}
MON_WEEKS = [
    (D(2026, 11, 2), D(2026, 11, 8)),
    (D(2026, 11, 9), D(2026, 11, 15)),
    (D(2026, 11, 16), D(2026, 11, 22)),
    (D(2026, 11, 23), D(2026, 11, 29)),
]


def iso(day):
    return day.isoformat()


def body(cycle, period=None, **extra):
    out = {"cycle": cycle, **extra}
    if period:
        out["periodStart"], out["periodEnd"] = iso(period[0]), iso(period[1])
    return out


def q(cycle, period):
    return f"cycle={cycle}&periodStart={iso(period[0])}&periodEnd={iso(period[1])}"


class _Ps:
    def __init__(self, prod_cycles):
        self.prod_cycles = prod_cycles
        self.prod_late_free_allowance = 0
        self.prod_late_deduction_slabs = []


class ScheduleTestCase(TestCase):
    TODAY = D(2026, 12, 10)
    # the never-paid-twice check of the period workflow tests (every row pays its own days, once; no day missing)
    assert_never_paid_twice = WorkflowTestCase.assert_never_paid_twice

    def setUp(self):
        _settings(
            prod_cycles=copy.deepcopy(BASE),
            prod_late_detection_enabled=False,
            prod_pf_rules=[],
            prod_esi_rules=[],
        )
        self.admin = _hr()
        for target in (
            "api.production_period.ist_today",
            "api.production_payroll_views.ist_today",
            "api.production_period_workflow.ist_today",
            # the attendance engine stops at "today": every day before TODAY has its shifts
            "api.attendance_final.ist_today",
        ):
            patch(target, return_value=self.TODAY).start()
        self.addCleanup(patch.stopall)
        payroll_progress.end_run()
        self.addCleanup(payroll_progress.end_run)

    # ── http ──

    def get(self, url, headers=None):
        return self.client.get(url, **(headers or self.admin))

    def post(self, url, data, headers=None):
        return self.client.post(url, data, content_type="application/json", **(headers or self.admin))

    def put(self, url, data, headers=None):
        return self.client.put(url, data, content_type="application/json", **(headers or self.admin))

    # ── helpers ──

    def gen(self, cycle, period=None, expect=201, headers=None, **extra):
        r = self.post(GEN, body(cycle, period, **extra), headers)
        self.assertEqual(r.status_code, expect, r.content[:600])
        return r.json()

    def close(self, cycle, period, paid=False):
        """Payroll Done (and Mark as Paid) written straight in: these tests are about the schedule, not the workflow."""
        now = timezone.now()
        ProductionPeriodClose.objects.create(
            cycle=cycle,
            period_start=period[0],
            period_end=period[1],
            finalized_at=now,
            finalized_by="test",
            paid_at=now if paid else None,
            paid_on=period[1] if paid else None,
        )
        if paid:
            Payroll.objects.filter(period_start=period[0], period_end=period[1], pay_cycle=cycle).update(
                payment_status=Payroll.PAYMENT_PAID
            )

    def gen_close(self, cycle, period, paid=False):
        out = self.gen(cycle, period)
        self.assertGreaterEqual(out["generated"], 1, out)
        self.close(cycle, period, paid)

    def set_cycle(self, cycle, expect=200, headers=None, **values):
        r = self.put(SETTINGS, {"prodCycles": {cycle: values}}, headers)
        self.assertEqual(r.status_code, expect, r.content[:600])
        return r.json()

    def nxt(self, cycle, headers=None):
        j = self.get(f"{NEXT}?cycle={cycle}", headers).json()
        return D.fromisoformat(j["periodStart"]), D.fromisoformat(j["periodEnd"])

    def rows(self, emp):
        return list(Payroll.objects.filter(employee=emp, period_start__isnull=False).order_by("period_start", "id"))


# ─────────────────────────────────────────────────────────────────────────────
#  1. The schedule maths (pure)
# ─────────────────────────────────────────────────────────────────────────────


class ScheduleMathsTests(SimpleTestCase):
    def schedule(self, cycle, live, history):
        return sched.schedule_of(_Ps({cycle: {**live, "history": history}}), cycle)

    def test_the_owners_example_monday_weeks_then_tuesday_weeks_from_16_november(self):
        s = self.schedule(
            "weekly",
            {"weekStart": "tuesday"},
            [{"from": None, "weekStart": "monday"}, {"from": "2026-11-16", "weekStart": "tuesday"}],
        )
        self.assertEqual(s.period_of(D(2026, 11, 15)), (D(2026, 11, 9), D(2026, 11, 15)))
        # Mon 16 - Mon 23 Nov (8 days), then Tuesday weeks
        for day in (D(2026, 11, 16), D(2026, 11, 20), D(2026, 11, 23)):
            self.assertEqual(s.period_of(day), (D(2026, 11, 16), D(2026, 11, 23)))
        self.assertEqual(s.period_of(D(2026, 11, 24)), (D(2026, 11, 24), D(2026, 11, 30)))
        self.assertEqual(
            s.between(D(2026, 11, 9), D(2026, 12, 1))[-2:],
            [(D(2026, 11, 24), D(2026, 11, 30)), (D(2026, 12, 1), D(2026, 12, 7))],
        )
        self.assertTrue(s.is_period(D(2026, 11, 16), D(2026, 11, 23)))
        self.assertFalse(s.is_period(D(2026, 11, 17), D(2026, 11, 23)))

    def test_a_change_that_starts_on_a_new_grid_start_is_a_normal_period(self):
        s = self.schedule(
            "weekly",
            {"weekStart": "tuesday"},
            [{"from": None, "weekStart": "monday"}, {"from": "2026-11-17", "weekStart": "tuesday"}],
        )
        self.assertEqual(s.period_of(D(2026, 11, 17)), (D(2026, 11, 17), D(2026, 11, 23)))
        # the old rule's period that would cross the change is cut the day before it
        self.assertEqual(s.period_of(D(2026, 11, 16)), (D(2026, 11, 16), D(2026, 11, 16)))

    def test_the_last_entry_follows_the_live_keys_and_no_history_is_the_old_behaviour(self):
        plain = sched.schedule_of(_Ps(copy.deepcopy(BASE)), "biweekly")
        self.assertEqual(plain.period_of(D(2026, 11, 20)), (D(2026, 11, 16), D(2026, 11, 29)))
        self.assertEqual(sched.history_line(_Ps(copy.deepcopy(BASE)), "weekly"), None)
        line = sched.history_line(
            _Ps(
                {
                    "weekly": {
                        "weekStart": "tuesday",
                        "history": [{"from": None, "weekStart": "monday"}, {"from": "2026-11-16", "weekStart": "x"}],
                    }
                }
            ),
            "weekly",
        )
        self.assertEqual(line, "Tuesday weeks from 16 Nov 2026; Monday weeks before.")

    def test_a_first_period_start_moves_forward_never_back(self):
        self.assertEqual(sched.forward_to(D(2026, 11, 2), "tuesday"), D(2026, 11, 3))
        self.assertEqual(sched.forward_to(D(2026, 11, 12), "monday"), D(2026, 11, 16))
        self.assertEqual(sched.forward_to(D(2026, 11, 16), "monday"), D(2026, 11, 16))


# ─────────────────────────────────────────────────────────────────────────────
#  2. Weekly: the week start changed after FINALIZED weeks (scenario a)
# ─────────────────────────────────────────────────────────────────────────────


class WeekStartAfterFinalizedTests(ScheduleTestCase):
    def setUp(self):
        super().setUp()
        self.w = _worker("SA1", cycle="weekly")
        _shifts(self.w, D(2026, 10, 19), D(2026, 12, 9))
        for week in MON_WEEKS:
            self.gen_close("weekly", week)
        self.assertEqual(self.nxt("weekly"), (D(2026, 11, 30), D(2026, 12, 6)))

    def test_the_next_period_starts_the_day_after_the_frontier_and_ends_with_the_first_new_week(self):
        out = self.set_cycle("weekly", weekStart="tuesday")["prodCycles"]["weekly"]
        self.assertEqual([h["effectiveFrom"] for h in out["history"]], [None, "2026-11-30"])
        self.assertEqual(out["historyText"], "Tuesday weeks from 30 Nov 2026; Monday weeks before.")
        self.assertEqual(self.nxt("weekly"), (D(2026, 11, 30), D(2026, 12, 7)))  # Mon 30 Nov - Mon 7 Dec, 8 days
        ps = PayrollSettings.get()
        # the finalized Monday weeks never move
        self.assertEqual(resolve_cycle_period(D(2026, 11, 25), ps, "weekly"), MON_WEEKS[3])
        self.assertEqual(resolve_cycle_period(D(2026, 12, 8), ps, "weekly"), (D(2026, 12, 8), D(2026, 12, 14)))
        # generate with no period = the same period; every day paid once, no gap
        made = self.gen("weekly")
        self.assertEqual((made["periodStart"], made["periodEnd"], made["generated"]), ("2026-11-30", "2026-12-07", 1))
        row = Payroll.objects.get(employee=self.w, period_start=D(2026, 11, 30))
        self.assertEqual((row.gross_salary, row.total_working_days, row.paid_ranges), (RATE * 8, 8, None))
        self.assert_never_paid_twice(self.w)
        # the period list walks the real periods: 30 Nov - 7 Dec is one of them, the finalized weeks are reachable
        listing = self.get(f"{PERIODS}?cycle=weekly&back=4").json()["periods"]
        by_start = {p["periodStart"]: p for p in listing}
        self.assertEqual((by_start["2026-11-30"]["periodEnd"], by_start["2026-11-30"]["days"]), ("2026-12-07", 8))
        self.assertEqual(by_start["2026-11-23"]["state"], "finalized")
        self.assertFalse(any(p["offSchedule"] for p in listing))

    def test_a_week_starting_earlier_sunday_never_offers_a_paid_week(self):
        self.set_cycle("weekly", weekStart="sunday")
        # Mon 30 Nov to the end of the first Sunday week starting on or after it (Sun 6 - Sat 12 Dec)
        self.assertEqual(self.nxt("weekly"), (D(2026, 11, 30), D(2026, 12, 12)))

    def test_reverting_before_anything_new_is_finalized_replaces_the_draft_by_the_new_period(self):
        self.set_cycle("weekly", weekStart="tuesday")
        self.gen("weekly")  # the draft 30 Nov - 7 Dec
        self.set_cycle("weekly", weekStart="monday")
        self.assertEqual(self.nxt("weekly"), (D(2026, 11, 30), D(2026, 12, 6)))
        made = self.gen("weekly")  # no replaceDrafts tick: this cycle's own draft after the frontier is regenerable
        self.assertEqual((made["generated"], made["replaced"]), (1, 1))
        self.assertEqual(made["replacedDetails"][0]["waiting"], [{"from": "2026-12-07", "to": "2026-12-07"}])
        self.assert_never_paid_twice(self.w)

    def test_a_manual_pick_that_leaves_days_unpaid_is_refused_with_the_days(self):
        _shifts(self.w, D(2026, 12, 10), D(2026, 12, 21))
        with (
            patch("api.production_period.ist_today", return_value=D(2026, 12, 22)),
            patch("api.production_payroll_views.ist_today", return_value=D(2026, 12, 22)),
            patch("api.attendance_final.ist_today", return_value=D(2026, 12, 22)),
        ):
            r = self.post(GEN, body("weekly", (D(2026, 12, 7), D(2026, 12, 13))))
            self.assertEqual(r.status_code, 409, r.content)
            j = r.json()
            self.assertEqual(j["code"], "gap")
            self.assertTrue(j["error"].startswith("Generate 30 Nov – 6 Dec 2026 first"), j["error"])
            self.assertEqual(j["gapDays"], [{"from": "2026-11-30", "to": "2026-12-06"}])
            self.assertEqual(j["generateFirst"], {"periodStart": "2026-11-30", "periodEnd": "2026-12-06"})
            self.assertFalse(Payroll.objects.filter(period_start=D(2026, 12, 7)).exists())
            # HR may leave the gap on purpose
            made = self.gen("weekly", (D(2026, 12, 7), D(2026, 12, 13)), allowGap=True)
            self.assertEqual(made["gapDays"], [{"from": "2026-11-30", "to": "2026-12-06"}])
            self.assertIn(
                "days left unpaid on purpose", AuditLog.objects.filter(module="payroll").latest("id").record_description
            )
            # the pointer still offers the unpaid week, which fills the gap
            self.assertEqual(self.nxt("weekly"), (D(2026, 11, 30), D(2026, 12, 6)))
            self.gen("weekly")
            self.assert_never_paid_twice(self.w)

    def test_the_settings_save_is_audited_with_the_old_and_new_rule(self):
        self.set_cycle("weekly", weekStart="tuesday")
        line = AuditLog.objects.filter(record_description__startswith="Weekly pay period changed").latest("id")
        self.assertIn("week start monday -> tuesday", line.record_description)
        self.assertIn("from 2026-11-30 (after the last finalized day 2026-11-29", line.record_description)
        self.assertEqual(line.old_values["weekStart"], "monday")
        self.assertEqual((line.new_values["weekStart"], line.new_values["effectiveFrom"]), ("tuesday", "2026-11-30"))
        self.assertEqual(line.new_values["firstPeriod"]["periodEnd"], "2026-12-07")

    def test_the_server_preview_matches_what_the_save_does(self):
        self.gen("weekly")  # a draft of the Monday week 30 Nov - 6 Dec
        p = self.get(f"{PREVIEW}?cycle=weekly&weekStart=tuesday").json()
        self.assertIsNone(p["problem"])
        self.assertEqual(p["frontier"], "2026-11-29")
        self.assertEqual(p["proposed"]["effectiveFrom"], "2026-11-30")
        self.assertEqual(
            (p["proposed"]["firstPeriod"]["periodStart"], p["proposed"]["firstPeriod"]["periodEnd"]),
            ("2026-11-30", "2026-12-07"),
        )
        self.assertEqual(p["proposed"]["next"]["periodEnd"], "2026-12-07")
        self.assertEqual(
            [(d["periodStart"], d["people"]) for d in p["draftsReplaced"]], [("2026-11-30", 1)]
        )  # the Monday-week draft is replaced when the new period is generated
        self.assertEqual(p["gapDays"], [])
        self.assertEqual(p["current"]["next"]["periodStart"], "2026-11-30")
        # nothing was saved
        self.assertEqual(cycle_config(PayrollSettings.get(), "weekly").week_start, "monday")
        self.set_cycle("weekly", weekStart="tuesday")
        self.assertEqual(self.nxt("weekly"), (D(2026, 11, 30), D(2026, 12, 7)))


class WeekStartAfterPaidTests(ScheduleTestCase):
    def test_paid_weeks_are_the_frontier_too_and_stay_reachable(self):
        w = _worker("SP1", cycle="weekly")
        _shifts(w, D(2026, 10, 19), D(2026, 12, 9))
        for week in MON_WEEKS[:2]:
            self.gen_close("weekly", week)
        for week in MON_WEEKS[2:]:
            self.gen_close("weekly", week, paid=True)
        self.set_cycle("weekly", weekStart="tuesday")
        self.assertEqual(self.nxt("weekly"), (D(2026, 11, 30), D(2026, 12, 7)))
        self.gen("weekly")
        self.assert_never_paid_twice(w)
        listing = self.get(f"{PERIODS}?cycle=weekly&back=1&around=2026-11-23").json()["periods"]
        self.assertEqual(next(p for p in listing if p["periodStart"] == "2026-11-23")["state"], "paid")
        self.assertEqual(
            self.get(f"/api/payroll/production/period-workflow?{q('weekly', MON_WEEKS[3])}").status_code, 200
        )


# ─────────────────────────────────────────────────────────────────────────────
#  3. Weekly: the last week only a DRAFT (scenario b): replaced, its Excess carried
# ─────────────────────────────────────────────────────────────────────────────


class WeekStartAfterDraftTests(ScheduleTestCase):
    def setUp(self):
        super().setUp()
        self.w = _worker("SB1", cycle="weekly")
        _shifts(self.w, D(2026, 10, 19), D(2026, 12, 9))
        for week in MON_WEEKS[:3]:
            self.gen_close("weekly", week)
        self.entry = PayrollExcessEntry.objects.create(
            employee=self.w,
            month=11,
            year=2026,
            pay_cycle="weekly",
            period_start=MON_WEEKS[3][0],
            period_end=MON_WEEKS[3][1],
            kind="excess",
            amount=Decimal("300"),
            remark="test bonus",
        )
        self.gen("weekly", MON_WEEKS[3])  # a draft, bonus 300
        self.set_cycle("weekly", weekStart="tuesday")

    def test_the_new_period_replaces_the_draft_without_the_tick_and_carries_its_excess(self):
        self.assertEqual(self.nxt("weekly"), (D(2026, 11, 23), D(2026, 11, 30)))  # Mon 23 - Mon 30 Nov
        made = self.gen("weekly")
        self.assertEqual((made["generated"], made["replaced"], made["skipped"]), (1, 1, 0))
        self.assertEqual(made["replacedDetails"][0]["waiting"], [])
        self.assertEqual(len(made["replacedDetails"][0]["excessMoved"]), 1)
        self.entry.refresh_from_db()
        self.assertEqual(
            (self.entry.period_start, self.entry.period_end, self.entry.status),
            (D(2026, 11, 23), D(2026, 11, 30), "active"),
        )
        self.assertTrue(PayrollExcessHistory.objects.filter(entry=self.entry, action="moved").exists())
        row = Payroll.objects.get(employee=self.w, period_start=D(2026, 11, 23))
        self.assertEqual((row.period_end, row.bonus, row.gross_salary), (D(2026, 11, 30), Decimal("300.00"), RATE * 8))
        self.assertFalse(SalarySlip.objects.filter(employee=self.w, period_end=D(2026, 11, 29)).exists())
        self.assert_never_paid_twice(self.w)

    def test_the_visually_next_tuesday_week_is_not_a_period_so_no_day_is_lost(self):
        r = self.post(GEN, body("weekly", (D(2026, 11, 24), D(2026, 11, 30))))
        self.assertEqual(r.status_code, 400)
        self.assertIn("The Weekly period containing 2026-11-24 is 2026-11-23 to 2026-11-30", r.json()["error"])


# ─────────────────────────────────────────────────────────────────────────────
#  4. BiWeekly / Monthly: the first period start moved (scenario c)
# ─────────────────────────────────────────────────────────────────────────────


class AnchorMovedTests(ScheduleTestCase):
    def setUp(self):
        super().setUp()
        self.b = _worker("SC1", cycle="biweekly")
        self.m = _worker("SC2", cycle="monthly")
        for emp in (self.b, self.m):
            _shifts(emp, D(2026, 10, 5), D(2026, 12, 9))

    def test_biweekly_forward_one_week_after_finalized_periods(self):
        for period in ((D(2026, 11, 2), D(2026, 11, 15)), (D(2026, 11, 16), D(2026, 11, 29))):
            self.gen_close("biweekly", period)
        self.set_cycle("biweekly", anchorDate="2026-12-07")
        # 30 Nov to the end of the first new fortnight starting on or after it (7 - 20 Dec)
        self.assertEqual(self.nxt("biweekly"), (D(2026, 11, 30), D(2026, 12, 20)))
        self.assertEqual(
            resolve_cycle_period(D(2026, 11, 20), PayrollSettings.get(), "biweekly"), (D(2026, 11, 16), D(2026, 11, 29))
        )

    def test_a_first_period_start_inside_a_finalized_period_is_refused(self):
        self.gen_close("biweekly", (D(2026, 11, 2), D(2026, 11, 15)))
        r = self.put(SETTINGS, {"prodCycles": {"biweekly": {"anchorDate": "2026-11-12"}}})
        self.assertEqual(r.status_code, 400)
        self.assertIn("is inside 2 Nov – 15 Nov 2026, which is finalized or paid", r.json()["error"])
        self.assertEqual(cycle_config(PayrollSettings.get(), "biweekly").anchor_date, D(2026, 11, 2))
        p = self.get(f"{PREVIEW}?cycle=biweekly&anchorDate=2026-11-12").json()
        self.assertIn("finalized or paid", p["problem"])

    def test_a_week_start_change_moves_the_anchor_forward_never_back(self):
        self.gen_close("biweekly", (D(2026, 11, 2), D(2026, 11, 15)))
        out = self.set_cycle("biweekly", weekStart="tuesday")["prodCycles"]["biweekly"]
        self.assertEqual(out["anchorDate"], "2026-11-03")  # Mon 2 Nov -> Tue 3 Nov, not back to Tue 27 Oct
        # 16 Nov to the end of the first Tuesday fortnight starting on or after it (17 - 30 Nov)
        self.assertEqual(self.nxt("biweekly"), (D(2026, 11, 16), D(2026, 11, 30)))

    def test_an_odd_weekday_typed_after_the_frontier_is_moved_forward(self):
        self.gen_close("biweekly", (D(2026, 11, 2), D(2026, 11, 15)))
        out = self.set_cycle("biweekly", anchorDate="2026-11-19")["prodCycles"]["biweekly"]  # a Thursday
        self.assertEqual(out["anchorDate"], "2026-11-23")
        self.assertEqual(self.nxt("biweekly"), (D(2026, 11, 16), D(2026, 12, 6)))

    def test_biweekly_draft_replaced_by_the_changeover_period(self):
        self.gen_close("biweekly", (D(2026, 11, 2), D(2026, 11, 15)))
        self.gen("biweekly", (D(2026, 11, 16), D(2026, 11, 29)))  # a draft
        self.set_cycle("biweekly", anchorDate="2026-11-23")
        self.assertEqual(self.nxt("biweekly"), (D(2026, 11, 16), D(2026, 12, 6)))
        made = self.gen("biweekly")
        self.assertEqual((made["generated"], made["replaced"]), (1, 1))
        self.assertEqual(Payroll.objects.get(employee=self.b, period_start=D(2026, 11, 16)).gross_salary, RATE * 21)
        self.assert_never_paid_twice(self.b)

    def test_monthly_after_a_finalized_first_period(self):
        self.gen_close("monthly", (D(2026, 11, 2), D(2026, 11, 29)))
        self.set_cycle("monthly", anchorDate="2026-12-07")
        # 30 Nov to the end of the first new four weeks starting on or after it (7 Dec - 3 Jan)
        self.assertEqual(self.nxt("monthly"), (D(2026, 11, 30), D(2027, 1, 3)))
        r = self.put(SETTINGS, {"prodCycles": {"monthly": {"anchorDate": "2026-11-16"}}})
        self.assertEqual(r.status_code, 400)  # inside the finalized 2 - 29 Nov

    def test_monthly_before_its_first_period_waits_for_it(self):
        self.set_cycle("monthly", anchorDate="2026-12-14")
        self.assertEqual(self.nxt("monthly"), (D(2026, 12, 14), D(2027, 1, 10)))
        r = self.post(GEN, body("monthly"))
        self.assertEqual(r.status_code, 400)
        self.assertIn("has not ended yet", r.json()["error"])
        self.assertFalse(Payroll.objects.exists())


# ─────────────────────────────────────────────────────────────────────────────
#  5. Independence of the cycles; the branch override (scenario d)
# ─────────────────────────────────────────────────────────────────────────────


class IndependenceTests(ScheduleTestCase):
    def test_changing_weekly_leaves_biweekly_and_monthly_alone(self):
        w = _worker("SD1", cycle="weekly")
        _shifts(w, D(2026, 11, 2), D(2026, 11, 29))
        for week in MON_WEEKS:
            self.gen_close("weekly", week)
        before = (self.nxt("biweekly"), self.nxt("monthly"), copy.deepcopy(PayrollSettings.get().prod_cycles))
        self.set_cycle("weekly", weekStart="tuesday")
        stored = PayrollSettings.get().prod_cycles
        self.assertEqual((self.nxt("biweekly"), self.nxt("monthly")), before[:2])
        self.assertEqual((stored["biweekly"], stored["monthly"]), (before[2]["biweekly"], before[2]["monthly"]))
        self.assertNotIn("history", stored["biweekly"])

    def test_a_branch_keeps_only_its_late_rules_and_never_freezes_the_schedule(self):
        unit = Branch.objects.create(name="Unit 2", code="SU2")
        role = Role.objects.create(
            name="Unit HR", permissions={"settings.production_payroll": "edit", "production_payroll": "edit"}
        )
        unit_hr = _hr("sched_unit", super_admin=False, role=role, branch=unit)
        bw = _worker("SD2", cycle="weekly", branch=unit)
        _shifts(bw, D(2026, 11, 2), D(2026, 12, 9))
        r = self.put(SETTINGS, {"prodCycles": {"weekly": {"weekStart": "tuesday"}}}, unit_hr)
        self.assertEqual((r.status_code, r.json()["error"]), (403, "company_wide_rule"))
        self.set_cycle("weekly", headers=unit_hr, lateFreeAllowance=5)
        self.assertEqual(
            BranchSettingsOverride.objects.get(branch=unit).overrides,
            {"prod_cycles": {"weekly": {"lateFreeAllowance": 5}}},
        )
        # the administrator changes Monthly and BiWeekly afterwards: the branch's workers follow, and keep their late rule
        self.set_cycle("monthly", anchorDate="2026-11-16")
        self.set_cycle("biweekly", lateFreeAllowance=1)
        ps_emp = settings_for_employee(bw)
        self.assertEqual(cycle_config(ps_emp, "monthly").anchor_date, D(2026, 11, 16))
        self.assertEqual(cycle_config(ps_emp, "biweekly").late_free_allowance, 1)
        self.assertEqual(cycle_config(ps_emp, "weekly").late_free_allowance, 5)
        self.assertEqual(self.nxt("monthly", unit_hr), self.nxt("monthly"))
        # a branch login generates on the company's schedule
        made = self.gen("weekly", headers=unit_hr)
        self.assertEqual((made["periodStart"], made["periodEnd"]), ("2026-11-30", "2026-12-06"))

    def test_an_old_branch_copy_of_every_cycle_no_longer_freezes_them(self):
        unit = Branch.objects.create(name="Unit 3", code="SU3")
        BranchSettingsOverride.objects.create(
            branch=unit,
            overrides={"prod_cycles": {"weekly": {"weekStart": "tuesday"}, "monthly": copy.deepcopy(BASE["monthly"])}},
        )
        bw = _worker("SD3", cycle="weekly", branch=unit)
        self.set_cycle("monthly", anchorDate="2026-11-16")
        ps_emp = settings_for_employee(bw)
        self.assertEqual(cycle_config(ps_emp, "weekly").week_start, "monday")
        self.assertEqual(cycle_config(ps_emp, "monthly").anchor_date, D(2026, 11, 16))


# ─────────────────────────────────────────────────────────────────────────────
#  6. A Missed Payroll row never moves the pointer (scenario g)
# ─────────────────────────────────────────────────────────────────────────────


class MissedPayrollPointerTests(ScheduleTestCase):
    def missed_row(self, emp):
        return Payroll.objects.create(
            employee=emp,
            salary_mode="shift",
            month=11,
            year=2026,
            period_start=D(2026, 11, 1),
            period_end=D(2026, 11, 30),
            pay_cycle="weekly",
            paid_ranges=[{"from": "2026-11-30", "to": "2026-11-30"}],
            base_salary=Decimal("500"),
            gross_salary=Decimal("500"),
            final_salary=Decimal("500"),
            status="paid",
            payment_status=Payroll.PAYMENT_PAID,
            source=Payroll.SOURCE_MISSED_PAYROLL,
        )

    def test_after_finalized_weeks(self):
        w, x = _worker("SG1", cycle="weekly"), _worker("SG2", cycle="weekly")
        for emp in (w, x):
            _shifts(emp, D(2026, 10, 19), D(2026, 12, 9))
        for week in MON_WEEKS:
            self.gen_close("weekly", week)
        self.missed_row(x)
        self.assertEqual(sched.frontier("weekly"), D(2026, 11, 29))
        self.assertEqual(self.nxt("weekly"), (D(2026, 11, 30), D(2026, 12, 6)))

    def test_with_nothing_finalized(self):
        x = _worker("SG3", cycle="weekly")
        self.missed_row(x)
        self.assertIsNone(sched.frontier("weekly"))
        # a first run: the latest week that has ended, not the Missed Payroll month's first week
        self.assertEqual(self.nxt("weekly"), (D(2026, 11, 30), D(2026, 12, 6)))


# ─────────────────────────────────────────────────────────────────────────────
#  7. A change made before 2026-12-03 (no history): Reset realigns; Payroll Done guard; joiners
# ─────────────────────────────────────────────────────────────────────────────


class LegacyChangeAndResetTests(ScheduleTestCase):
    def setUp(self):
        super().setUp()
        self.w = _worker("SL1", cycle="weekly")
        _shifts(self.w, D(2026, 10, 19), D(2026, 12, 9))
        self.j = _worker("SL2", cycle="weekly", join_date="2026-11-25")
        _shifts(self.j, D(2026, 11, 25), D(2026, 12, 9))
        for week in MON_WEEKS:
            self.gen_close("weekly", week)
        # the week start written straight into the settings, as a change before the schedule history existed
        cycles = copy.deepcopy(PayrollSettings.get().prod_cycles)
        cycles["weekly"] = {"weekStart": "tuesday"}
        _settings(prod_cycles=cycles)
        # another cycle's draft, which Reset of Weekly never touches
        self.b = _worker("SL3", cycle="biweekly")
        _shifts(self.b, D(2026, 11, 2), D(2026, 12, 9))
        self.gen("biweekly", (D(2026, 11, 16), D(2026, 11, 29)))

    def test_the_stub_period_never_reparks_a_worker_who_joined_before_its_paid_days(self):
        self.assertEqual(self.nxt("weekly"), (D(2026, 11, 24), D(2026, 11, 30)))  # not aligned: still a Tuesday week
        self.gen("weekly")
        row = Payroll.objects.get(employee=self.j, period_start=D(2026, 11, 24))
        self.assertEqual(parse_ranges(row.paid_ranges), [(D(2026, 11, 30), D(2026, 11, 30))])
        self.assertFalse(row.new_joiner_parked)  # joined 25 Nov: inside the label, before the one day it pays
        status = self.get(f"{STATUS}?{q('weekly', (D(2026, 11, 24), D(2026, 11, 30)))}").json()
        self.assertIsNone(next(e for e in status["employees"] if e["employeeCode"] == "SL2")["joinedOn"])

    def test_payroll_done_refuses_a_period_overlapping_a_finalized_one_or_off_the_schedule(self):
        self.gen("weekly")
        stub = (D(2026, 11, 24), D(2026, 11, 30))
        problems = sched.finalize_problems("weekly", *stub)
        self.assertEqual(len(problems), 1)
        self.assertIn("overlaps 23 Nov – 29 Nov 2026, which is already finalized", problems[0])
        self.assertEqual(wf.schedule_problems("weekly", *stub), problems)  # the period workflow asks the same
        off = sched.finalize_problems("weekly", D(2026, 11, 30), D(2026, 12, 6))
        self.assertTrue(any("is not a period of the Weekly schedule" in p for p in off), off)

    def test_the_schedule_says_it_is_not_aligned_and_reset_realigns_it(self):
        self.gen("weekly")  # the stub 24 - 30 Nov (two drafts)
        finalized_rows = Payroll.objects.filter(pay_cycle="weekly", period_end__lte=D(2026, 11, 29)).count()
        self.j.status = "inactive"
        self.j.save(update_fields=["status"])
        info = self.get(f"{SCHEDULE}?cycle=weekly").json()
        self.assertEqual((info["frontier"], info["aligned"]), ("2026-11-29", False))
        plan = info["reset"]
        self.assertEqual(plan["effectiveFrom"], "2026-11-30")
        self.assertEqual(
            [(d["periodStart"], d["people"], d["inactive"]) for d in plan["drafts"]], [("2026-11-24", 2, 1)]
        )
        self.assertEqual(plan["after"]["next"]["periodEnd"], "2026-12-07")
        self.assertTrue(info["can"]["reset"])
        self.assertEqual(self.post(RESET, {"cycle": "weekly"}).status_code, 400)  # not confirmed
        r = self.post(RESET, {"cycle": "weekly", "confirm": True, "reason": "realign after the week start change"})
        self.assertEqual(r.status_code, 200, r.content)
        out = r.json()
        self.assertEqual((out["people"], out["effectiveFrom"]), (2, "2026-11-30"))
        self.assertFalse(Payroll.objects.filter(period_start=D(2026, 11, 24)).exists())  # the inactive worker's too
        self.assertEqual(
            Payroll.objects.filter(pay_cycle="weekly", period_end__lte=D(2026, 11, 29)).count(), finalized_rows
        )  # finalized rows never touched
        self.assertTrue(
            Payroll.objects.filter(employee=self.b, pay_cycle="biweekly").exists()
        )  # other cycles untouched
        self.assertTrue(self.get(f"{SCHEDULE}?cycle=weekly").json()["aligned"])
        self.assertEqual(self.nxt("weekly"), (D(2026, 11, 30), D(2026, 12, 7)))
        self.gen("weekly")
        self.assert_never_paid_twice(self.w)
        line = AuditLog.objects.filter(record_description__startswith="Weekly pay periods reset").latest("id")
        self.assertIn("2 draft payslip(s)", line.record_description)
        self.assertIn("Reason: realign after the week start change", line.record_description)

    def test_saving_the_same_rule_again_realigns_too(self):
        self.set_cycle("weekly", weekStart="tuesday")
        self.assertEqual(self.nxt("weekly"), (D(2026, 11, 30), D(2026, 12, 7)))

    def test_an_old_rules_periods_are_listed_off_the_schedule_and_still_open(self):
        listing = self.get(f"{PERIODS}?cycle=weekly&back=4").json()["periods"]
        old = next(p for p in listing if p["periodStart"] == "2026-11-23")
        self.assertEqual((old["periodEnd"], old["state"], old["offSchedule"]), ("2026-11-29", "finalized", True))
        self.assertEqual(self.get(f"{STATUS}?{q('weekly', MON_WEEKS[3])}").status_code, 200)
        r = self.post(GEN, body("weekly", MON_WEEKS[3], regenerate=True))
        self.assertEqual(r.status_code, 400)  # a generation is always a period of the schedule


# ─────────────────────────────────────────────────────────────────────────────
#  8. Remove generated payroll
# ─────────────────────────────────────────────────────────────────────────────


class RemoveGeneratedPayrollTests(ScheduleTestCase):
    WEEK = (D(2026, 11, 30), D(2026, 12, 6))

    def setUp(self):
        super().setUp()
        self.a, self.b, self.c = (_worker(code, cycle="weekly") for code in ("SR1", "SR2", "SR3"))
        for emp in (self.a, self.b, self.c):
            _shifts(emp, D(2026, 11, 2), D(2026, 12, 9))
        self.gen("weekly", self.WEEK)
        Payroll.objects.filter(employee=self.c, period_start=self.WEEK[0]).update(payment_status=Payroll.PAYMENT_PAID)
        self.b.status = "inactive"
        self.b.save(update_fields=["status"])
        PayrollExcessEntry.objects.create(
            employee=self.a, month=12, year=2026, pay_cycle="weekly", period_start=self.WEEK[0],
            period_end=self.WEEK[1], kind="detection", amount=Decimal("50"), remark="canteen",
        )  # fmt: skip

    def test_drafts_only_with_a_reason_and_a_confirmation(self):
        plan = self.get(f"{REMOVE_PREVIEW}?{q('weekly', self.WEEK)}").json()
        self.assertEqual(sorted(r["employeeCode"] for r in plan["rows"]), ["SR1", "SR2"])
        self.assertEqual((plan["people"], plan["inactive"], plan["refusal"], plan["can"]), (2, 1, None, True))
        self.assertEqual([k["employeeCode"] for k in plan["kept"]], ["SR3"])
        self.assertEqual(len(plan["excess"]), 1)
        self.assertEqual(self.post(REMOVE, body("weekly", self.WEEK, confirm=True)).status_code, 400)  # no reason
        self.assertEqual(self.post(REMOVE, body("weekly", self.WEEK, reason="wrong week")).status_code, 400)
        r = self.post(REMOVE, body("weekly", self.WEEK, confirm=True, reason="generated too early"))
        self.assertEqual(r.status_code, 200, r.content)
        left = Payroll.objects.filter(period_start=self.WEEK[0])
        self.assertEqual(list(left.values_list("employee__employee_code", flat=True)), ["SR3"])  # the paid salary stays
        self.assertFalse(SalarySlip.objects.filter(employee=self.a, period_start=self.WEEK[0]).exists())
        # the Excess entry stays keyed to the period: it applies again when the week is generated
        self.assertTrue(
            PayrollExcessEntry.objects.filter(employee=self.a, period_start=self.WEEK[0], status="active").exists()
        )
        line = AuditLog.objects.filter(module="payroll", action="delete").latest("id")
        self.assertIn("Reason: generated too early", line.record_description)
        self.assertEqual(len(line.old_values["removedDrafts"]), 2)

    def test_a_finalized_period_is_refused(self):
        self.close("weekly", self.WEEK)
        plan = self.get(f"{REMOVE_PREVIEW}?{q('weekly', self.WEEK)}").json()
        self.assertIn("finalized", plan["refusal"])
        r = self.post(REMOVE, body("weekly", self.WEEK, confirm=True, reason="clean up"))
        self.assertEqual(r.status_code, 409)
        self.assertEqual(Payroll.objects.filter(period_start=self.WEEK[0]).count(), 3)

    def test_the_schedule_lists_the_periods_with_drafts(self):
        info = self.get(f"{SCHEDULE}?cycle=weekly").json()
        self.assertEqual(
            [(g["periodStart"], g["people"], g["onSchedule"]) for g in info["generatedPeriods"]],
            [("2026-11-30", 2, True)],
        )


# ─────────────────────────────────────────────────────────────────────────────
#  9. Production Automatic Generation (payroll_auto_generation.py)
# ─────────────────────────────────────────────────────────────────────────────


class ProductionAutoGenerationTests(ScheduleTestCase):
    def setUp(self):
        super().setUp()
        self.w = _worker("SX1", cycle="weekly")
        self.b = _worker("SX2", cycle="biweekly")
        for emp in (self.w, self.b):
            _shifts(emp, D(2026, 10, 19), D(2026, 12, 9))
        for week in MON_WEEKS:
            self.gen_close("weekly", week)
        self.set_cycle("weekly", weekStart="tuesday")

    def test_off_by_default_and_the_staff_run_is_unchanged(self):
        self.assertFalse(auto.production_enabled())
        run = auto.run(PayrollAutoGenerationRun.TRIGGER_MANUAL, "HR", today=self.TODAY)
        out = auto.run_json(run)
        self.assertEqual((len(out["months"]), out["production"]), (2, []))
        self.assertFalse(Payroll.objects.filter(period_start=D(2026, 11, 30)).exists())

    def test_each_run_generates_every_ended_period_from_the_pointer_by_the_same_helper(self):
        r = self.put("/api/payroll/auto-generation", {"productionEnabled": True})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertTrue(r.json()["productionEnabled"])
        self.assertIn(
            "production cycles switched on", AuditLog.objects.filter(module="payroll").latest("id").record_description
        )
        cfg = auto.config_json(True, now=datetime(2026, 12, 10, 12, 0, tzinfo=FACTORY_TZ))
        by = {c["cycle"]: c for c in cfg["production"]}
        # Weekly: the changeover period has ended; BiWeekly and Monthly (first run): the latest period that has ended
        self.assertEqual(
            [(p["periodStart"], p["periodEnd"], p["willGenerate"]) for p in by["weekly"]["periods"]],
            [("2026-11-30", "2026-12-07", True)],
        )
        self.assertEqual(
            [(p["periodStart"], p["periodEnd"]) for p in by["biweekly"]["periods"]], [("2026-11-16", "2026-11-29")]
        )
        self.assertEqual(
            [(p["periodStart"], p["periodEnd"]) for p in by["monthly"]["periods"]], [("2026-11-02", "2026-11-29")]
        )
        run = auto.run(PayrollAutoGenerationRun.TRIGGER_MANUAL, "HR", today=self.TODAY, staff=False)
        out = auto.run_json(run)
        self.assertEqual(out["months"], [])
        done = {(p["cycle"], p["periodStart"]): p for p in out["production"]}
        self.assertEqual(done[("weekly", "2026-11-30")]["generated"], 1)
        self.assertEqual(done[("biweekly", "2026-11-16")]["generated"], 1)
        row = Payroll.objects.get(employee=self.w, period_start=D(2026, 11, 30))
        self.assertEqual((row.period_end, row.gross_salary), (D(2026, 12, 7), RATE * 8))
        self.assertEqual(ProductionPeriodClose.objects.count(), 4)  # nothing finalized by the run
        # the next run works the drafts out again (never twice)
        auto.run(PayrollAutoGenerationRun.TRIGGER_MANUAL, "HR", today=self.TODAY, staff=False)
        self.assertEqual(Payroll.objects.filter(employee=self.w, period_start=D(2026, 11, 30)).count(), 1)
        self.assert_never_paid_twice(self.w)

    def test_a_confirmed_or_finalized_period_is_left_alone(self):
        auto.save_settings(None, None, "HR", production=True)
        with patch.object(wf, "is_confirmed", return_value=True):
            run = auto.run(PayrollAutoGenerationRun.TRIGGER_MANUAL, "HR", today=self.TODAY, staff=False)
        weekly = [p for p in auto.run_json(run)["production"] if p["cycle"] == "weekly"]
        self.assertEqual((weekly[0]["action"], weekly[0]["generated"]), ("skipped", 0))
        self.assertIn("confirmed", weekly[0]["reason"])
        self.assertFalse(Payroll.objects.filter(period_start=D(2026, 11, 30)).exists())

    def test_the_production_switch_alone_makes_the_daily_run_due(self):
        PayrollAutoGeneration.objects.update_or_create(pk=1, defaults={"enabled": False, "run_at": time(1, 0)})
        auto.save_settings(None, None, "HR", production=True)
        row = PayrollAutoGeneration.objects.get(pk=1)
        now = datetime(2026, 12, 10, 2, 0, tzinfo=FACTORY_TZ)
        self.assertTrue(auto.due(row, now))
        run = auto.scheduled_tick(now)
        self.assertIsNotNone(run)
        out = auto.run_json(run)
        self.assertEqual(out["months"], [])  # the staff switch is off: no staff month
        self.assertTrue(any(p["action"] == "generated" for p in out["production"]))
        self.assertIsNone(auto.scheduled_tick(now))  # once a day
