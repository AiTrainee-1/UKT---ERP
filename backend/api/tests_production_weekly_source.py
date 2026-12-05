"""
Production Payroll, WEEKLY SOURCE OF TRUTH (owner 2026-12-04, production_consolidation.py).

What these tests guarantee:

* Payroll is generated ONLY on the Weekly page, every week, for EVERY active production worker (Weekly / BiWeekly / Monthly
  / no category); each row is stamped with the worker's category (Payroll.pay_category); a draft generated again is
  re-stamped; a finalized week keeps its stamp. Generate / dry run for biweekly / monthly answer 409.
* BiWeekly / Monthly windows = 2 / 4 weekly periods counted from the category's first week (derived from the old first
  period start until saved; a saved one must be a weekly period start after the last finalized window).
* A window's figures are the sums of its weekly rows; it can be finalized only once EVERY week of it is finalized on the
  Weekly page (refused naming the weeks); Mark as Paid makes ONE batch of the weekly rows; the bank file pays each worker
  the sum of their weekly nets; Unlock of a finalized, unpaid window.
* Excess / Detection is entered on the Weekly page for any worker whatever their category (none too): it is on the week's
  row, so a BiWeekly worker's amount is in the window's sums, batch and bank file; a BiWeekly / Monthly window refuses one.
* Never paid twice: the Weekly Mark as Paid pays only rows stamped Weekly; a row is in one batch only; a category move
  mid-window keeps each week with the page of its stamp; a held worker is never paid by a window.
* Switch-over: an old finalized BiWeekly period stays history; old BiWeekly drafts are replaced by the weeks (their
  unpaid days paid there as catch-up days).
* Automatic generation works out weeks only; the exports of each page list only that page's category.

Calendar (2026; "today" is 10 March): Monday weeks 2-8 Feb, 9-15 Feb, 16-22 Feb, 23 Feb-1 Mar, 2-8 Mar. BiWeekly windows
(first week 2 Feb, derived from the old first period start): 2-15 Feb, 16 Feb-1 Mar. Monthly: 2 Feb-1 Mar. Every worker
earns 1 shift a day at Rs 500, so a full week is Rs 3,500 gross.

Run via: DATABASE_URL= DB_TEST_NAME=test_uktex_<you> python manage.py test api.tests_production_weekly_source --keepdb
"""

from __future__ import annotations

import io
from datetime import date
from decimal import Decimal
from unittest.mock import patch

from django.db import IntegrityError, transaction
from django.test import TestCase
from django.utils import timezone
from openpyxl import load_workbook

from . import payroll_progress
from . import production_consolidation as consolidation
from .models import (
    AttendanceDayRecord,
    AuditLog,
    Payroll,
    PayrollExcessEntry,
    PayrollSettings,
    ProductionPaymentBatch,
    ProductionPaymentBatchRow,
    ProductionPeriodClose,
    SalarySlip,
    StaffPayrollStanding,
)
from .payroll_views import _generate_production_payroll
from .production_coverage import day_count, each_day, parse_ranges
from .production_period import resolve_cycle_period
from .tests_production_cycles import ALL_FROM_MON, _hr, _settings, _shifts, _worker

D = date
TODAY = D(2026, 3, 10)
W1 = (D(2026, 2, 2), D(2026, 2, 8))
W2 = (D(2026, 2, 9), D(2026, 2, 15))
W3 = (D(2026, 2, 16), D(2026, 2, 22))
W4 = (D(2026, 2, 23), D(2026, 3, 1))
B1 = (W1[0], W2[1])  # BiWeekly window 2-15 Feb
B2 = (W3[0], W4[1])  # BiWeekly window 16 Feb - 1 Mar
M1 = (W1[0], W4[1])  # Monthly window 2 Feb - 1 Mar
RATE = Decimal("500")

GEN = "/api/payroll/production/generate"
SKIP = "/api/payroll/production/skip-check"
FINALIZE = "/api/payroll/production/period-finalize"
PAID = "/api/payroll/production/period-paid"
UNLOCK = "/api/payroll/production/period-unlock"
WORKFLOW = "/api/payroll/production/period-workflow"
CONFIRM = "/api/payroll/production/period-confirm"
ASSIGN = "/api/employees/production/assign"
C_WINDOWS = "/api/payroll/production/consolidated/windows"
C_WINDOW = "/api/payroll/production/consolidated/window"
C_ROWS = "/api/payroll/production/consolidated/rows"
C_SCHEDULE = "/api/payroll/production/consolidated/schedule"
C_FINALIZE = "/api/payroll/production/consolidated/finalize"
C_UNLOCK = "/api/payroll/production/consolidated/unlock"
C_PAID = "/api/payroll/production/consolidated/paid"
C_HOLD = "/api/payroll/production/consolidated/hold"
C_STATEMENT = "/api/payroll/production/consolidated/statement"
C_DOWNLOAD = "/api/payroll/production/consolidated/download/statement"
C_HISTORY = "/api/payroll/production/consolidated/history"
EXCESS_ADD = "/api/production-payroll-excess/entries"
EXCESS_PERIOD = "/api/production-payroll-excess/period"
STATEMENT = "/api/payroll/production/salary-statement"
SETTINGS = "/api/payroll-settings"


def iso(day: date) -> str:
    return day.isoformat()


def body(cycle, period, **extra) -> dict:
    return {"cycle": cycle, "periodStart": iso(period[0]), "periodEnd": iso(period[1]), **extra}


def qs(cycle, period, **extra) -> str:
    out = f"cycle={cycle}&periodStart={iso(period[0])}&periodEnd={iso(period[1])}"
    return out + "".join(f"&{k}={v}" for k, v in extra.items())


class WeeklySourceTestCase(TestCase):
    def setUp(self):
        _settings(
            prod_cycles=dict(ALL_FROM_MON), prod_late_detection_enabled=False, prod_pf_rules=[], prod_esi_rules=[]
        )
        self.admin = _hr()
        for target in (
            "api.production_period.ist_today",
            "api.production_payroll_views.ist_today",
            "api.production_period_workflow.ist_today",
        ):
            patch(target, return_value=TODAY).start()
        self.addCleanup(patch.stopall)
        payroll_progress.end_run()
        self.addCleanup(payroll_progress.end_run)
        self.n = 0

    # ── http ──

    def get(self, url, headers=None):
        return self.client.get(url, **(headers or self.admin))

    def post(self, url, data, headers=None):
        return self.client.post(url, data, content_type="application/json", **(headers or self.admin))

    def put(self, url, data, headers=None):
        return self.client.put(url, data, content_type="application/json", **(headers or self.admin))

    # ── people and steps ──

    def worker(self, cycle, code=None, **kw):
        self.n += 1
        emp = _worker(code or f"WS{self.n:02d}", cycle=cycle, **kw)
        _shifts(emp, D(2026, 1, 5), D(2026, 3, 9))
        return emp

    def gen(self, week, expect=201, **extra):
        r = self.post(GEN, body("weekly", week, **extra))
        self.assertEqual(r.status_code, expect, r.content[:800])
        return r.json()

    def finalize_week(self, week, expect=201):
        r = self.post(FINALIZE, body("weekly", week))
        self.assertEqual(r.status_code, expect, r.content[:800])
        return r.json()

    def pay_week(self, week, expect=200):
        r = self.post(PAID, body("weekly", week, paidOn=iso(TODAY)))
        self.assertEqual(r.status_code, expect, r.content[:800])
        return r.json()

    def finalize_window(self, cycle, window, expect=201):
        r = self.post(C_FINALIZE, body(cycle, window))
        self.assertEqual(r.status_code, expect, r.content[:800])
        return r.json()

    def pay_window(self, cycle, window, expect=200):
        r = self.post(C_PAID, body(cycle, window, paidOn=iso(TODAY)))
        self.assertEqual(r.status_code, expect, r.content[:800])
        return r.json()

    def row(self, emp, week) -> Payroll:
        return Payroll.objects.get(employee=emp, period_start=week[0], period_end=week[1])

    def move(self, emp, cycle):
        r = self.post(ASSIGN, {"employeeIds": [emp.id], "cycle": cycle, "confirm": True, "reason": "Moved by the test"})
        self.assertEqual(r.status_code, 200, r.content[:800])
        emp.refresh_from_db()

    def assert_never_paid_twice(self, emp):
        """Every payroll row of the worker pays its own days only (no day in two rows), and pays exactly its days x Rs 500;
        no row is in two batches (the OneToOne), and a paid row is in exactly one batch or was paid before batches."""
        seen: dict[date, int] = {}
        for p in Payroll.objects.filter(employee=emp, period_start__isnull=False).order_by("period_start", "id"):
            ranges = parse_ranges(p.paid_ranges) or [(p.period_start, p.period_end)]
            for day in each_day(ranges):
                self.assertNotIn(day, seen, f"{day} is paid by payroll {seen.get(day)} and payroll {p.pk}")
                seen[day] = p.pk
            self.assertEqual(p.gross_salary, RATE * day_count(ranges), f"payroll {p.pk} pays exactly its days")
            self.assertLessEqual(ProductionPaymentBatchRow.objects.filter(payroll=p).count(), 1)
        return seen


# ─────────────────────────────────────────────────────────────────────────────
#  1. Weekly generation for every category, stamping, refusals
# ─────────────────────────────────────────────────────────────────────────────


class WeeklyGenerationTests(WeeklySourceTestCase):
    def test_a_week_is_generated_for_every_category_and_for_workers_with_none(self):
        w, b, m, u = self.worker("weekly"), self.worker("biweekly"), self.worker("monthly"), self.worker(None)
        out = self.gen(W1)
        self.assertEqual(out["generated"], 4, out)
        stamps = {p.employee_id: (p.pay_cycle, p.pay_category) for p in Payroll.objects.filter(period_start=W1[0])}
        self.assertEqual(stamps[w.id], ("weekly", "weekly"))
        self.assertEqual(stamps[b.id], ("weekly", "biweekly"))
        self.assertEqual(stamps[m.id], ("weekly", "monthly"))
        self.assertEqual(stamps[u.id], ("weekly", "unassigned"))
        # the same weekly rules for everyone: a full week, 7 x Rs 500, PF / ESI judged on x4
        for emp in (w, b, m, u):
            p = self.row(emp, W1)
            self.assertEqual(p.gross_salary, Decimal("3500.00"))
            slip = SalarySlip.objects.get(employee=emp, period_start=W1[0], period_end=W1[1])
            self.assertEqual(slip.pay_cycle, "weekly")
            self.assertEqual(slip.breakdown_details["deductions"]["monthlyEquivalentFactor"], 4)
            self.assertEqual(slip.breakdown_details["payCategory"], p.pay_category)

    def test_the_week_status_splits_this_period_by_category_and_names_the_unassigned_blocker(self):
        self.worker("weekly"), self.worker("biweekly"), self.worker(None, code="WSU")
        self.gen(W1)
        r = self.get(f"{WORKFLOW}?{qs('weekly', W1)}")
        self.assertEqual(r.status_code, 200)
        data = r.json()
        self.assertEqual(data["categories"]["weekly"]["inPayroll"], 1)
        self.assertEqual(data["categories"]["biweekly"]["inPayroll"], 1)
        self.assertEqual(data["categories"]["unassigned"]["inPayroll"], 1)
        self.assertNotIn("confirmed", data)
        self.assertNotIn("confirm", data["can"])
        self.assertTrue(any("no pay category" in b for b in data["finalizeBlockers"]), data["finalizeBlockers"])
        # finalize is refused with the reason
        r = self.post(FINALIZE, body("weekly", W1))
        self.assertEqual(r.status_code, 409)
        self.assertIn("no pay category", r.json()["error"])

    def test_holding_the_unassigned_worker_lets_the_week_be_finalized(self):
        self.worker("weekly")
        u = self.worker(None)
        self.gen(W1)
        r = self.post(
            "/api/payroll/production/hold-workers",
            body("weekly", W1, employeeIds=[u.id], hold=True, reason="No pay category"),
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.assertTrue(self.row(u, W1).on_hold)
        self.finalize_week(W1)

    def test_no_confirm_step_finalize_needs_none_and_the_confirm_endpoints_are_gone(self):
        self.worker("weekly")
        self.gen(W1)
        r = self.post(CONFIRM, body("weekly", W1))
        self.assertEqual(r.status_code, 410)
        out = self.finalize_week(W1)
        self.assertEqual(out["state"], "finalized")

    def test_generating_a_draft_again_re_stamps_it_and_a_finalized_week_keeps_its_stamp(self):
        b = self.worker("biweekly")
        self.gen(W1)
        self.assertEqual(self.row(b, W1).pay_category, "biweekly")
        self.move(b, "monthly")
        self.gen(W1, regenerate=True)
        self.assertEqual(self.row(b, W1).pay_category, "monthly")
        self.finalize_week(W1)
        self.move(b, "weekly")
        out = self.gen(W1, regenerate=True, expect=409)
        self.assertIn("finalized", out["error"])
        self.assertEqual(self.row(b, W1).pay_category, "monthly")

    def test_generate_and_the_dry_run_are_refused_on_biweekly_and_monthly(self):
        self.worker("biweekly")
        for cycle, window in (("biweekly", B1), ("monthly", M1)):
            r = self.post(GEN, body(cycle, window))
            self.assertEqual(r.status_code, 409, r.content)
            self.assertEqual(r.json()["code"], "consolidated")
            self.assertIn("Weekly page", r.json()["error"])
            r = self.get(f"{SKIP}?{qs(cycle, window)}")
            self.assertEqual(r.status_code, 409)
        self.assertFalse(Payroll.objects.exists())

    def test_a_category_move_parks_nobody_on_the_weekly_page(self):
        b = self.worker("biweekly")
        self.gen(W1)
        self.move(b, "weekly")
        self.gen(W2)
        p = self.row(b, W2)
        self.assertFalse(p.new_joiner_parked)
        self.assertEqual(p.pay_category, "weekly")

    def test_a_new_joiner_of_any_category_is_parked_on_the_weekly_page(self):
        b = self.worker("biweekly", join_date="2026-02-04")
        self.gen(W1)
        p = self.row(b, W1)
        self.assertTrue(p.new_joiner_parked)
        self.assertEqual(p.parked_reason, Payroll.PARKED_NEW_JOINER)


# ─────────────────────────────────────────────────────────────────────────────
#  2. Windows
# ─────────────────────────────────────────────────────────────────────────────


class WindowTests(WeeklySourceTestCase):
    def test_windows_come_from_the_first_week_derived_from_the_old_first_period_start(self):
        ps = PayrollSettings.get()
        wins = consolidation.windows_for(ps, "biweekly")
        self.assertEqual(wins.window_of(D(2026, 2, 10)), B1)
        self.assertEqual(wins.window_of(D(2026, 2, 16)), B2)
        self.assertEqual(wins.window_of(D(2026, 2, 1)), (D(2026, 1, 19), D(2026, 2, 1)))
        self.assertEqual(wins.weeks_in(B1), [W1, W2])
        monthly = consolidation.windows_for(ps, "monthly")
        self.assertEqual(monthly.window_of(D(2026, 2, 20)), M1)
        self.assertEqual(monthly.weeks_in(M1), [W1, W2, W3, W4])
        # every reader of the cycle's period sees the window
        self.assertEqual(resolve_cycle_period(D(2026, 2, 20), ps, "biweekly"), B2)
        self.assertEqual(resolve_cycle_period(D(2026, 2, 20), ps, "monthly"), M1)
        # 13 Monthly windows a year: 52 weeks / 4
        count = len(monthly.between(D(2026, 3, 2), D(2027, 2, 28)))
        self.assertEqual(count, 13)

    def test_thursday_weeks_move_the_derived_first_week_to_the_next_thursday(self):
        cycles = dict(ALL_FROM_MON)
        cycles["weekly"] = {"weekStart": "thursday"}
        _settings(prod_cycles=cycles)
        ps = PayrollSettings.get()
        first, saved = consolidation.first_week(ps, "biweekly")
        self.assertEqual(first, D(2026, 2, 5))  # the first Thursday on or after Mon 2 Feb
        self.assertFalse(saved)
        wins = consolidation.windows_for(ps, "biweekly")
        self.assertEqual(wins.window_of(D(2026, 2, 10)), (D(2026, 2, 5), D(2026, 2, 18)))

    def test_a_saved_first_week_counts_the_windows_and_is_validated_and_audited(self):
        r = self.put(SETTINGS, {"prodCycles": {"biweekly": {"firstWeek": "2026-02-10"}}})
        self.assertEqual(r.status_code, 400, r.content)
        self.assertIn("not the first day of a weekly period", r.json()["error"])
        r = self.put(SETTINGS, {"prodCycles": {"weekly": {"firstWeek": "2026-02-09"}}})
        self.assertEqual(r.status_code, 400)
        r = self.put(SETTINGS, {"prodCycles": {"biweekly": {"firstWeek": "2026-02-09"}}})
        self.assertEqual(r.status_code, 200, r.content)
        cycles = r.json()["prodCycles"]
        self.assertEqual(cycles["biweekly"]["firstWeek"], "2026-02-09")
        self.assertTrue(cycles["biweekly"]["firstWeekSaved"])
        self.assertFalse(cycles["monthly"]["firstWeekSaved"])
        wins = consolidation.windows_for(PayrollSettings.get(), "biweekly")
        self.assertEqual(wins.window_of(D(2026, 2, 10)), (D(2026, 2, 9), D(2026, 2, 22)))
        self.assertTrue(AuditLog.objects.filter(record_description__contains="BiWeekly first week changed").exists())

    def test_a_first_week_inside_a_finalized_window_is_refused(self):
        b = self.worker("biweekly")
        for week in (W1, W2):
            self.gen(week)
            self.finalize_week(week)
        self.finalize_window("biweekly", B1)
        self.assertTrue(self.row(b, W1))
        r = self.put(SETTINGS, {"prodCycles": {"biweekly": {"firstWeek": "2026-02-09"}}})
        self.assertEqual(r.status_code, 400)
        self.assertIn("finalized", r.json()["error"])
        r = self.put(SETTINGS, {"prodCycles": {"biweekly": {"firstWeek": "2026-02-23"}}})
        self.assertEqual(r.status_code, 200, r.content)
        # the finalized window keeps its dates; the week between it and the new first week is a window of its own
        wins = consolidation.windows_for(PayrollSettings.get(), "biweekly")
        self.assertEqual(wins.window_of(D(2026, 2, 10)), B1)
        self.assertEqual(wins.window_of(D(2026, 2, 18)), W3)
        self.assertEqual(wins.window_of(D(2026, 2, 24)), (D(2026, 2, 23), D(2026, 3, 8)))

    def test_the_schedule_endpoint_lists_windows_with_their_weeks_and_previews_a_first_week(self):
        self.worker("biweekly")
        self.gen(W1)
        self.finalize_week(W1)
        r = self.get(f"{C_SCHEDULE}?cycle=biweekly")
        self.assertEqual(r.status_code, 200, r.content)
        data = r.json()
        self.assertEqual(data["firstWeek"], "2026-02-02")
        self.assertFalse(data["firstWeekSaved"])
        windows = {(w["periodStart"], w["periodEnd"]): w for w in data["windows"]}
        b1 = windows[(iso(B1[0]), iso(B1[1]))]
        self.assertEqual([w["state"] for w in b1["weeks"]], ["finalized", "not_generated"])
        self.assertEqual(b1["state"], "open")
        r = self.get(f"{C_SCHEDULE}?cycle=biweekly&firstWeek=2026-02-11")
        self.assertIn("not the first day", r.json()["proposed"]["problem"])
        r = self.get(f"{C_SCHEDULE}?cycle=weekly")
        self.assertEqual(r.status_code, 400)


# ─────────────────────────────────────────────────────────────────────────────
#  3. A window: sums, finalize, pay, unlock
# ─────────────────────────────────────────────────────────────────────────────


class WindowWorkflowTests(WeeklySourceTestCase):
    def setUp(self):
        super().setUp()
        self.w = self.worker("weekly", code="WSW", bank_account="111", bank_ifsc="IFSC0001")
        self.b = self.worker("biweekly", code="WSB", bank_account="222", bank_ifsc="IFSC0002")
        self.b2 = self.worker("biweekly", code="WSC", bank_account="333", bank_ifsc="IFSC0003")
        self.m = self.worker("monthly", code="WSM")

    def weeks(self, *weeks, finalize=True):
        for week in weeks:
            self.gen(week)
            if finalize:
                self.finalize_week(week)

    def test_the_window_sums_are_the_sums_of_the_weekly_rows(self):
        # a different number of shifts in each week, so the sums are not a multiple of one week
        AttendanceDayRecord.objects.filter(employee=self.b, date=D(2026, 2, 10)).update(shifts_earned=Decimal("0.50"))
        self.weeks(W1, W2, finalize=False)
        r = self.get(f"{C_ROWS}?{qs('biweekly', B1)}")
        self.assertEqual(r.status_code, 200, r.content)
        data = r.json()
        workers = {w["code"]: w for w in data["workers"]}
        self.assertEqual(set(workers), {"WSB", "WSC"})
        rows = list(Payroll.objects.filter(employee=self.b, period_start__in=[W1[0], W2[0]]))
        mine = workers["WSB"]
        self.assertEqual(len(mine["weeks"]), 2)
        self.assertAlmostEqual(mine["totals"]["net"], float(sum(p.final_salary for p in rows)), places=2)
        self.assertAlmostEqual(mine["totals"]["gross"], float(sum(p.gross_salary for p in rows)), places=2)
        self.assertAlmostEqual(mine["totals"]["shifts"], float(sum(p.present_days for p in rows)), places=2)
        self.assertAlmostEqual(mine["totals"]["deductions"], float(sum(p.deductions for p in rows)), places=2)
        self.assertEqual(mine["missingWeeks"], [])
        self.assertAlmostEqual(
            data["totals"]["net"],
            float(sum(p.final_salary for p in Payroll.objects.filter(pay_category="biweekly"))),
            places=2,
        )
        # a weekly worker and a monthly worker are not in the BiWeekly window
        self.assertNotIn("WSW", workers)

    def test_finalize_is_refused_until_every_week_of_the_window_is_finalized(self):
        self.weeks(W1)
        self.gen(W2)
        r = self.post(C_FINALIZE, body("biweekly", B1))
        self.assertEqual(r.status_code, 409)
        self.assertIn("9 Feb", r.json()["error"])
        self.assertEqual(
            [(w["periodStart"], w["periodEnd"]) for w in r.json()["missingWeeks"]], [(iso(W2[0]), iso(W2[1]))]
        )
        status = self.get(f"{C_WINDOW}?{qs('biweekly', B1)}").json()
        self.assertEqual(status["state"], "open")
        self.assertFalse(status["can"]["finalize"])
        self.finalize_week(W2)
        status = self.get(f"{C_WINDOW}?{qs('biweekly', B1)}").json()
        self.assertEqual(status["state"], "ready")
        self.assertTrue(status["can"]["finalize"])
        out = self.finalize_window("biweekly", B1)
        self.assertEqual(out["state"], "finalized")
        close = ProductionPeriodClose.objects.get(cycle="biweekly", period_start=B1[0], period_end=B1[1])
        self.assertTrue(close.snapshot["consolidated"])
        self.assertEqual(close.snapshot["inPayroll"], 2)

    def test_mark_paid_makes_one_batch_of_the_weekly_rows_and_the_bank_file_sums_them(self):
        self.weeks(W1, W2)
        self.finalize_window("biweekly", B1)
        out = self.pay_window("biweekly", B1)
        self.assertEqual(out["state"], "paid")
        self.assertEqual(out["rowsPaid"], 4)
        batch = ProductionPaymentBatch.objects.get(cycle="biweekly")
        self.assertEqual((batch.period_start, batch.period_end), B1)
        self.assertTrue(batch.code.startswith("PPB-B-2026-02-"))
        paid_rows = Payroll.objects.filter(production_batch_row__batch=batch)
        self.assertEqual({p.employee_id for p in paid_rows}, {self.b.id, self.b2.id})
        self.assertTrue(all(p.payment_status == Payroll.PAYMENT_PAID for p in paid_rows))
        expected = sum(p.final_salary for p in paid_rows)
        self.assertEqual(batch.total_net, expected)
        # the bank file: one line per worker, the sum of their two weeks
        check = self.get(f"/api/payroll/production/batch/bank-check?id={batch.id}").json()
        amounts = {r["code"]: r["amount"] for r in check["included"]}
        mine = sum(p.final_salary for p in paid_rows.filter(employee=self.b))
        self.assertEqual(amounts["WSB"], float(mine))
        self.assertEqual(len(check["included"]), 2)
        r = self.get(f"/api/payroll/production/batch/download/bank-file?id={batch.id}")
        self.assertEqual(r.status_code, 200)
        ws = load_workbook(io.BytesIO(r.content)).active
        lines = [row for row in ws.iter_rows(min_row=3, values_only=True) if row[2]]
        self.assertEqual(len(lines), 2)
        self.assertEqual({row[2]: row[4] for row in lines}["WSB"], int(Decimal(mine).to_integral_value()))
        # the weekly and monthly workers were not paid
        self.assertEqual(self.row(self.w, W1).payment_status, Payroll.PAYMENT_NOT_PAID)
        self.assertEqual(self.row(self.m, W1).payment_status, Payroll.PAYMENT_NOT_PAID)
        # paying again is refused; nothing is paid twice
        r = self.post(C_PAID, body("biweekly", B1, paidOn=iso(TODAY)))
        self.assertEqual(r.status_code, 409)
        self.assertEqual(ProductionPaymentBatch.objects.filter(cycle="biweekly").count(), 1)

    def test_the_batch_statement_has_one_line_per_worker_with_the_weeks_under_it(self):
        self.weeks(W1, W2)
        self.finalize_window("biweekly", B1)
        self.pay_window("biweekly", B1)
        batch = ProductionPaymentBatch.objects.get(cycle="biweekly")
        data = self.get(f"/api/payroll/production/batch/statement?id={batch.id}").json()
        lines = [row for group in data["groups"] for row in group["rows"]]
        self.assertEqual(len(lines), 2)
        line = next(r for r in lines if r["values"]["code"] == "WSB")
        self.assertEqual(len(line["weeks"]), 2)
        self.assertEqual(line["values"]["days"], 14.0)
        self.assertIn("2 WEEKS", line["values"]["remarks"])
        r = self.get(f"/api/payroll/production/batch/download/statement?id={batch.id}&fmt=xlsx")
        self.assertEqual(r.status_code, 200)
        self.assertIn("Weekly details", load_workbook(io.BytesIO(r.content)).sheetnames)
        # the payroll statement: one line per worker and week, the week in its last column
        r = self.get(f"/api/payroll/production/batch/download/report?id={batch.id}")
        ws = load_workbook(io.BytesIO(r.content)).active
        lines = [row for row in ws.iter_rows(min_row=4, values_only=True) if row[0]]
        self.assertEqual(lines[0][-1], "Week")
        self.assertEqual(len(lines) - 1, 4)
        # the batch detail lists each worker once, their weeks added up
        detail = self.get(f"/api/payroll/production/batch?id={batch.id}").json()
        self.assertEqual(sorted(w["weeks"] for w in detail["workers"]), [2, 2])

    def test_a_finalized_unpaid_window_can_be_unlocked_and_its_weeks_only_then(self):
        self.weeks(W1, W2)
        self.finalize_window("biweekly", B1)
        # a week of a finalized window cannot be unlocked on the Weekly page
        r = self.post(UNLOCK, body("weekly", W1, reason="Fix a figure"))
        self.assertEqual(r.status_code, 409)
        self.assertIn("BiWeekly window", r.json()["error"])
        r = self.post(C_UNLOCK, body("biweekly", B1, reason="Fix a figure"))
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["state"], "ready")
        r = self.post(UNLOCK, body("weekly", W1, reason="Fix a figure"))
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["state"], "generated")
        # paid: locked for good
        self.finalize_week(W1)
        self.finalize_window("biweekly", B1)
        self.pay_window("biweekly", B1)
        r = self.post(C_UNLOCK, body("biweekly", B1, reason="Too late"))
        self.assertEqual(r.status_code, 409)

    def test_old_period_endpoints_refuse_a_window(self):
        self.weeks(W1, W2)
        r = self.post(FINALIZE, body("biweekly", B1))
        self.assertEqual(r.status_code, 409)
        self.finalize_window("biweekly", B1)
        r = self.post(PAID, body("biweekly", B1, paidOn=iso(TODAY)))
        self.assertEqual(r.status_code, 409)
        self.assertIn("consolidated window", r.json()["error"])
        self.assertFalse(Payroll.objects.filter(payment_status=Payroll.PAYMENT_PAID).exists())

    def test_the_window_list_and_status_say_what_each_week_is(self):
        self.weeks(W1)
        r = self.get(f"{C_WINDOWS}?cycle=biweekly")
        self.assertEqual(r.status_code, 200, r.content)
        data = r.json()
        self.assertEqual(data["next"], {"periodStart": iso(B1[0]), "periodEnd": iso(B1[1])})
        first = next(w for w in data["windows"] if w["periodStart"] == iso(B1[0]))
        self.assertTrue(first["isNext"])
        self.assertEqual(first["weeksFinalized"], 1)
        status = self.get(f"{C_WINDOW}?{qs('biweekly', B1)}").json()
        rows = self.get(f"{C_ROWS}?{qs('biweekly', B1)}").json()
        mine = next(w for w in rows["workers"] if w["code"] == "WSB")
        self.assertEqual([m["periodStart"] for m in mine["missingWeeks"]], [iso(W2[0])])
        self.assertEqual(status["counts"]["withMissingWeeks"], 2)


# ─────────────────────────────────────────────────────────────────────────────
#  3b. Excess / Detection: entered on the week (Weekly page), paid with the week in its window
# ─────────────────────────────────────────────────────────────────────────────


class WeeklyExcessTests(WeeklySourceTestCase):
    def excess(self, cycle, period, emps, kind="excess", amount="300", expect=200):
        r = self.post(
            EXCESS_ADD,
            body(cycle, period, kind=kind, amount=amount, remark="Target bonus", employeeIds=[e.id for e in emps]),
        )
        self.assertEqual(r.status_code, expect, r.content[:800])
        return r.json()

    def options(self, cycle, period) -> dict:
        r = self.get(f"{EXCESS_PERIOD}?{qs(cycle, period)}")
        self.assertEqual(r.status_code, 200, r.content[:800])
        return {o["code"]: o for o in r.json()["employeeOptions"]}

    def test_every_production_worker_may_get_one_on_the_week_whatever_their_category(self):
        self.worker("weekly", code="WXW"), self.worker("biweekly", code="WXB"), self.worker("monthly", code="WXM")
        u = self.worker(None, code="WXU")
        options = self.options("weekly", W1)
        self.assertEqual({c: (o["eligible"], o["reason"]) for c, o in options.items()}, {
            "WXW": (True, None), "WXB": (True, None), "WXM": (True, None), "WXU": (True, None),
        })  # fmt: skip
        out = self.excess("weekly", W1, [u], amount="250")
        self.assertEqual((len(out["created"]), out["refused"]), (1, []))
        self.gen(W1)
        p = self.row(u, W1)
        self.assertEqual(
            (p.pay_category, p.bonus, p.final_salary), ("unassigned", Decimal("250.00"), Decimal("3750.00"))
        )

    def test_an_excess_of_a_biweekly_worker_is_paid_with_the_week_in_its_window(self):
        b = self.worker("biweekly", code="WXB", bank_account="222", bank_ifsc="IFSC0002")
        # entered before the week is generated: the engine puts it on the week's row
        self.assertEqual(len(self.excess("weekly", W1, [b])["created"]), 1)
        self.gen(W1)
        self.gen(W2)
        p1 = self.row(b, W1)
        self.assertEqual((p1.pay_cycle, p1.pay_category), ("weekly", "biweekly"))
        self.assertEqual(
            (p1.gross_salary, p1.bonus, p1.final_salary),
            (Decimal("3500.00"), Decimal("300.00"), Decimal("3800.00")),
        )
        # entered after: it goes on the generated row at once
        out = self.excess("weekly", W2, [b], kind="detection", amount="100")
        self.assertEqual(out["payrollUpdated"], 1)
        p2 = self.row(b, W2)
        self.assertEqual((p2.bonus, p2.final_salary), (Decimal("-100.00"), Decimal("3400.00")))
        # the BiWeekly window adds the weeks up, the excess and the detection included
        data = self.get(f"{C_ROWS}?{qs('biweekly', B1)}").json()
        mine = {w["code"]: w for w in data["workers"]}["WXB"]
        self.assertEqual([(w["bonus"], w["net"]) for w in mine["weeks"]], [(300.0, 3800.0), (-100.0, 3400.0)])
        self.assertEqual((mine["totals"]["bonus"], mine["totals"]["net"]), (200.0, 7200.0))
        self.assertEqual(data["totals"]["net"], 7200.0)
        # and pays them: the window's batch and the bank file carry the weeks' nets with the excess
        self.finalize_week(W1)
        self.finalize_week(W2)
        self.excess("weekly", W1, [b], expect=409)  # a finalized week takes no more
        self.finalize_window("biweekly", B1)
        self.pay_window("biweekly", B1)
        batch = ProductionPaymentBatch.objects.get(cycle="biweekly")
        self.assertEqual(batch.total_net, Decimal("7200.00"))
        check = self.get(f"/api/payroll/production/batch/bank-check?id={batch.id}").json()
        self.assertEqual({r["code"]: r["amount"] for r in check["included"]}, {"WXB": 7200.0})

    def test_biweekly_and_monthly_windows_refuse_an_excess_and_point_to_the_weekly_page(self):
        b = self.worker("biweekly", code="WXB")
        for cycle, window, label in (("biweekly", B1, "BiWeekly"), ("monthly", M1, "Monthly")):
            out = self.excess(cycle, window, [b], expect=409)
            self.assertEqual(out["code"], "consolidated")
            self.assertIn("entered on the Weekly page", out["error"])
            self.assertIn(f"the {label} page adds up the weekly payroll", out["error"])
            option = self.options(cycle, window)["WXB"]
            self.assertEqual(
                (option["eligible"], option["reason"]),
                (False, f"Entered on the Weekly page ({label} adds up the weekly payroll)"),
            )
        self.assertFalse(PayrollExcessEntry.objects.exists())


# ─────────────────────────────────────────────────────────────────────────────
#  4. Never paid twice: the Weekly page, a category move, hold
# ─────────────────────────────────────────────────────────────────────────────


class NeverPaidTwiceTests(WeeklySourceTestCase):
    def test_the_weekly_mark_as_paid_pays_only_the_rows_stamped_weekly(self):
        w, b, m = self.worker("weekly"), self.worker("biweekly"), self.worker("monthly")
        self.gen(W1)
        self.finalize_week(W1)
        out = self.pay_week(W1)
        self.assertEqual(out["workersPaid"], 1)
        self.assertEqual(self.row(w, W1).payment_status, Payroll.PAYMENT_PAID)
        self.assertEqual(self.row(b, W1).payment_status, Payroll.PAYMENT_NOT_PAID)
        self.assertEqual(self.row(m, W1).payment_status, Payroll.PAYMENT_NOT_PAID)
        batch = ProductionPaymentBatch.objects.get(cycle="weekly")
        self.assertEqual(list(batch.rows.values_list("employee_id", flat=True)), [w.id])
        # the weekly statement lists the weekly workers only; category=all lists the week
        data = self.get(f"{STATEMENT}?{qs('weekly', W1)}").json()
        codes = {r["values"]["code"] for g in data["groups"] for r in g["rows"]}
        self.assertEqual(codes, {w.employee_code})
        data = self.get(f"{STATEMENT}?{qs('weekly', W1, category='all')}").json()
        codes = {r["values"]["code"] for g in data["groups"] for r in g["rows"]}
        self.assertEqual(codes, {w.employee_code, b.employee_code, m.employee_code})

    def test_a_row_is_in_one_batch_only(self):
        b = self.worker("biweekly")
        for week in (W1, W2):
            self.gen(week)
            self.finalize_week(week)
        self.finalize_window("biweekly", B1)
        self.pay_window("biweekly", B1)
        row = self.row(b, W1)
        other = ProductionPaymentBatch.objects.create(
            cycle="weekly", period_start=W1[0], period_end=W1[1], month=2, year=2026, seq=99, code="PPB-W-TEST-099"
        )
        with self.assertRaises(IntegrityError), transaction.atomic():
            ProductionPaymentBatchRow.objects.create(batch=other, payroll=row, employee=b, net=row.final_salary)
        # the Weekly page's Mark as Paid of the week cannot pick it up either
        self.pay_week(W1)
        self.assertEqual(ProductionPaymentBatchRow.objects.filter(payroll=row).count(), 1)
        self.assert_never_paid_twice(b)

    def test_a_category_move_mid_window_keeps_each_week_with_the_page_of_its_stamp(self):
        b = self.worker("biweekly")
        self.gen(W1)
        self.finalize_week(W1)
        self.move(b, "weekly")
        self.gen(W2)
        self.finalize_week(W2)
        self.assertEqual(self.row(b, W1).pay_category, "biweekly")
        self.assertEqual(self.row(b, W2).pay_category, "weekly")
        # the Weekly page pays week 2; the BiWeekly window pays week 1 only
        self.pay_week(W2)
        self.assertEqual(self.row(b, W2).payment_status, Payroll.PAYMENT_PAID)
        rows = self.get(f"{C_ROWS}?{qs('biweekly', B1)}").json()
        mine = next(w for w in rows["workers"] if w["employeeId"] == b.id)
        self.assertEqual([w["status"] for w in mine["weeks"]], ["in_payroll", "other_category"])
        self.finalize_window("biweekly", B1)
        out = self.pay_window("biweekly", B1)
        self.assertEqual(out["rowsPaid"], 1)
        self.assertEqual(self.row(b, W1).payment_status, Payroll.PAYMENT_PAID)
        batches = {r.payroll_id: r.batch.cycle for r in ProductionPaymentBatchRow.objects.filter(employee=b)}
        self.assertEqual(batches, {self.row(b, W1).pk: "biweekly", self.row(b, W2).pk: "weekly"})
        self.assert_never_paid_twice(b)

    def test_a_held_worker_is_never_paid_by_a_window_and_is_listed_as_held(self):
        b, b2 = self.worker("biweekly"), self.worker("biweekly")
        self.gen(W1)
        self.finalize_week(W1)
        # held from the window on while it is open: the row of the finalized week follows (its window is open)
        r = self.post(C_HOLD, body("biweekly", B1, employeeIds=[b.id], hold=True, reason="Documents missing"))
        self.assertEqual(r.status_code, 200, r.content)
        self.assertTrue(self.row(b, W1).on_hold)
        self.gen(W2)
        self.assertTrue(self.row(b, W2).on_hold)  # the engine holds a row of a held worker
        self.finalize_week(W2)
        rows = self.get(f"{C_ROWS}?{qs('biweekly', B1)}").json()
        mine = next(w for w in rows["workers"] if w["employeeId"] == b.id)
        self.assertTrue(mine["held"])
        self.assertEqual(rows["counts"]["held"], 1)
        self.finalize_window("biweekly", B1)
        out = self.pay_window("biweekly", B1)
        self.assertEqual(out["rowsPaid"], 2)  # b2's two weeks
        self.assertFalse(Payroll.objects.filter(employee=b, payment_status=Payroll.PAYMENT_PAID).exists())
        # Hold / Unhold of a finalized window is refused
        r = self.post(C_HOLD, body("biweekly", B1, employeeIds=[b.id], hold=False))
        self.assertEqual(r.status_code, 409)
        self.assert_never_paid_twice(b2)

    def test_a_worker_held_by_their_standing_after_the_weeks_were_finalized_is_left_out(self):
        b, b2 = self.worker("biweekly"), self.worker("biweekly")
        for week in (W1, W2):
            self.gen(week)
            self.finalize_week(week)
        StaffPayrollStanding.objects.create(employee=b, hold=True, hold_from=B1[0], hold_since=timezone.now())
        self.finalize_window("biweekly", B1)
        # flagged on hold at the window's finalize: listed on the week's Hold page (Move to Missed Payroll from there)
        self.assertTrue(self.row(b, W1).on_hold)
        out = self.pay_window("biweekly", B1)
        self.assertEqual(out["rowsPaid"], 2)
        self.assertEqual(self.row(b, W1).payment_status, Payroll.PAYMENT_NOT_PAID)
        hold_page = self.get(f"/api/payroll/production/period-pages/hold?{qs('weekly', W1)}").json()
        self.assertIn(b.id, [r["employeeId"] for r in hold_page["rows"]])
        self.assertTrue(next(r for r in hold_page["rows"] if r["employeeId"] == b.id)["canMove"])
        self.assertIsNotNone(b2)


# ─────────────────────────────────────────────────────────────────────────────
#  5. Switch-over from the old per-cycle BiWeekly
# ─────────────────────────────────────────────────────────────────────────────


class SwitchOverTests(WeeklySourceTestCase):
    def old_period(self, emp, period, *, finalize=False, paid=False):
        """A row of the OLD per-cycle BiWeekly generation (before 2026-12-04), worked out by the engine itself."""
        p = _generate_production_payroll(emp, period[0], period[1], pay_cycle="biweekly")["payroll"]
        if finalize or paid:
            now = timezone.now()
            ProductionPeriodClose.objects.get_or_create(
                cycle="biweekly",
                period_start=period[0],
                period_end=period[1],
                defaults={"finalized_at": now, "finalized_by": "old", "paid_at": now if paid else None, "snapshot": {}},
            )
        if paid:
            Payroll.objects.filter(pk=p.pk).update(payment_status=Payroll.PAYMENT_PAID)
        return p

    def test_an_old_finalized_period_stays_history_and_an_old_draft_is_replaced_by_the_weeks(self):
        b = self.worker("biweekly")
        old_final = self.old_period(b, (D(2026, 1, 19), D(2026, 2, 1)), finalize=True, paid=True)
        old_draft = self.old_period(b, B1)
        out = self.gen(W1)  # no replaceDrafts: an old per-cycle draft is replaced by the week on its own
        self.assertEqual(out["generated"], 1, out)
        self.assertEqual(out["replaced"], 1)
        self.assertFalse(Payroll.objects.filter(pk=old_draft.pk).exists())
        self.assertTrue(Payroll.objects.filter(pk=old_final.pk, payment_status=Payroll.PAYMENT_PAID).exists())
        self.assertEqual(self.row(b, W1).paid_ranges, None)  # the week, whole
        self.gen(W2)
        # the old finalized period is still served as history
        r = self.get(f"{WORKFLOW}?{qs('biweekly', (D(2026, 1, 19), D(2026, 2, 1)))}")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["state"], "paid")
        self.assertTrue(r.json()["history"])
        self.assert_never_paid_twice(b)

    def test_the_history_list_has_the_old_per_cycle_periods_and_never_a_window(self):
        b = self.worker("biweekly")
        old_paid, old_final = (D(2026, 1, 5), D(2026, 1, 18)), (D(2026, 1, 19), D(2026, 2, 1))
        self.old_period(b, old_paid, finalize=True, paid=True)
        final_row = self.old_period(b, old_final, finalize=True)
        for week in (W1, W2):
            self.gen(week)
            self.finalize_week(week)
        self.finalize_window("biweekly", B1)  # a consolidated window is never history
        r = self.get(f"{C_HISTORY}?cycle=biweekly")
        self.assertEqual(r.status_code, 200, r.content)
        data = r.json()
        self.assertEqual(data["label"], "BiWeekly")
        self.assertEqual(
            [(p["periodStart"], p["periodEnd"], p["state"]) for p in data["periods"]],
            [(iso(old_final[0]), iso(old_final[1]), "finalized"), (iso(old_paid[0]), iso(old_paid[1]), "paid")],
        )
        first = data["periods"][0]
        self.assertEqual((first["rows"], first["paidRows"], first["days"]), (1, 0, 14))
        self.assertEqual(first["net"], float(Payroll.objects.get(pk=final_row.pk).final_salary))
        self.assertEqual(data["periods"][1]["stateLabel"], "Paid")
        self.assertEqual(self.get(f"{C_HISTORY}?cycle=monthly").json()["periods"], [])
        self.assertEqual(self.get(f"{C_HISTORY}?cycle=weekly").status_code, 400)

    def test_an_old_draft_before_the_week_is_replaced_and_its_days_are_paid_as_catch_up(self):
        b = self.worker("biweekly")
        self.old_period(b, (D(2026, 1, 5), D(2026, 1, 18)), finalize=True, paid=True)
        old_draft = self.old_period(b, (D(2026, 1, 19), D(2026, 2, 1)))
        self.gen(W1)
        self.assertFalse(Payroll.objects.filter(pk=old_draft.pk).exists())
        week = self.row(b, W1)
        self.assertEqual(parse_ranges(week.paid_ranges), [(D(2026, 1, 19), W1[1])])
        self.assertEqual(week.gross_salary, RATE * 21)
        self.assert_never_paid_twice(b)

    def test_a_week_overlapping_an_old_finalized_period_pays_only_its_unpaid_days(self):
        cycles = dict(ALL_FROM_MON)
        cycles["weekly"] = {"weekStart": "thursday"}
        _settings(prod_cycles=cycles)
        b = self.worker("biweekly")
        self.old_period(b, (D(2026, 1, 19), D(2026, 2, 1)), finalize=True)
        week = (D(2026, 1, 29), D(2026, 2, 4))  # Thursday week across the old period's end
        self.gen(week)
        p = self.row(b, week)
        self.assertEqual(parse_ranges(p.paid_ranges), [(D(2026, 2, 2), D(2026, 2, 4))])
        self.assertEqual(p.gross_salary, RATE * 3)
        self.assert_never_paid_twice(b)


# ─────────────────────────────────────────────────────────────────────────────
#  6. Automatic generation and the exports of each page
# ─────────────────────────────────────────────────────────────────────────────


class AutomaticAndExportTests(WeeklySourceTestCase):
    def test_the_automatic_run_works_out_weeks_only_for_every_category(self):
        from . import payroll_auto_generation as auto

        w, b, m = self.worker("weekly"), self.worker("biweekly"), self.worker("monthly")
        plan = auto.production_plan(TODAY)
        self.assertEqual([item["cycle"] for item in plan], ["weekly"])
        entries = auto.run_production(TODAY)
        self.assertTrue(entries)
        self.assertTrue(all(e["cycle"] == "weekly" for e in entries))
        rows = Payroll.objects.filter(period_start__isnull=False)
        self.assertTrue(rows.exists())
        self.assertEqual(set(rows.values_list("pay_cycle", flat=True)), {"weekly"})
        self.assertEqual(set(rows.values_list("employee_id", flat=True)), {w.id, b.id, m.id})
        self.assertEqual(set(rows.values_list("pay_category", flat=True)), {"weekly", "biweekly", "monthly"})

    def test_the_window_statement_lists_the_category_with_combined_figures(self):
        w, b = self.worker("weekly"), self.worker("biweekly")
        for week in (W1, W2):
            self.gen(week)
        data = self.get(f"{C_STATEMENT}?{qs('biweekly', B1)}").json()
        lines = [r for g in data["groups"] for r in g["rows"]]
        self.assertEqual([r["values"]["code"] for r in lines], [b.employee_code])
        net = sum(p.final_salary for p in Payroll.objects.filter(employee=b))
        self.assertEqual(Decimal(str(lines[0]["values"]["net"])), net)
        self.assertEqual(len(lines[0]["weeks"]), 2)
        # the production salary statement endpoint answers a window the same way
        same = self.get(f"{STATEMENT}?{qs('biweekly', B1)}").json()
        self.assertEqual(same["total"]["values"]["net"], data["total"]["values"]["net"])
        for fmt in ("pdf", "xlsx"):
            r = self.get(f"{C_DOWNLOAD}?{qs('biweekly', B1, fmt=fmt)}")
            self.assertEqual(r.status_code, 200, fmt)
        # the window's issues read its weekly rows (each week's own)
        r = self.get(f"/api/payroll/production/issues?{qs('biweekly', B1)}")
        self.assertEqual(r.status_code, 200, r.content[:300])
        self.assertIsNotNone(w)

    def test_missed_payroll_is_moved_from_the_week_never_from_a_window(self):
        b = self.worker("biweekly")
        for week in (W1, W2):
            self.gen(week)
            self.finalize_week(week)
        self.finalize_window("biweekly", B1)
        r = self.post(
            "/api/missed-payroll/move",
            {"kind": "production", **body("biweekly", B1), "employeeIds": [b.id], "from": "skipped"},
        )
        self.assertEqual(r.status_code, 409, r.content[:300])
        self.assertIn("consolidated window", r.json()["error"])

    def test_the_report_center_statement_prints_the_window_per_worker(self):
        self.worker("weekly"), self.worker("biweekly", code="WSRB")
        for week in (W1, W2):
            self.gen(week)
        r = self.client.get(
            "/api/reports/run/hr-production-salary-statement",
            {"cycle": "biweekly", "dateFrom": "2026-02-10", "dateTo": "2026-02-10"},
            **self.admin,
        )
        self.assertEqual(r.status_code, 200, r.content[:600])
        data = r.json()
        lines = [row for row in data["rows"] if not row.get("_kind")]
        self.assertEqual([row["code"] for row in lines], ["WSRB"])
        # the fortnight prints one column per day (owner 2026-12-05: the printed Wages Statement), every day paid
        self.assertEqual([c["key"] for c in data["columns"]][5:19], [f"d{i}" for i in range(1, 15)])
        self.assertTrue(all(lines[0][f"d{i}"] is not None for i in range(1, 15)))
        self.assertTrue(any("window" in n for n in data["notes"]))
        r = self.client.get(
            "/api/reports/run/hr-production-salary-statement",
            {"cycle": "weekly", "dateFrom": "2026-02-02", "dateTo": "2026-02-08"},
            **self.admin,
        )
        codes = [row["code"] for row in r.json()["rows"] if not row.get("_kind")]
        self.assertNotIn("WSRB", codes)
