"""
Production Payroll pages (owner 2026-12-03): the Staff Payroll restructure per cycle and pay period.

What these tests guarantee:

* Generate -> Confirm (every This Period row Cleared, the period frozen until Undo confirm with a reason) -> Payroll Done
  (needs Confirm) -> Mark as Paid; Unlock of a finalized, unpaid period goes back to Confirmed.
* Hold lasts until Unhold (StaffPayrollStanding, shared with staff): every later period's row is held when it is
  generated, the engine never releases a hold, Unhold brings this and later open periods back; Hold / Unhold / Add are
  refused while the period is confirmed or finalized. Held rows are out of This Period, its statement and its bank file.
* The pages: Hold, New Joiners (Add to Payroll), Skipped (and why), Not Included (`relevant`), their counts, and Move to
  Missed Payroll offered only once the period is finalized.
* Every Mark as Paid makes ONE numbered batch ("PPB-W-2026-02-001") of exactly the rows it paid; nobody is ever in two
  batches; a double Mark as Paid pays nobody twice; the bank file is per batch only and every download is logged.
* A worker held in several periods of one month: moved to Missed Payroll from a finalized period, their ONE entry of the
  month pays every held row of the month's finalized periods (each worked out for its own period, replaced on Done) plus
  the month's days no payroll paid; it waits until those periods are finalized; no day is ever paid twice.
* What the worker's app calls Paid is the payment status: Confirm (Cleared) never reads as Paid.

Calendar (2026; "today" is 10 March): Weekly Monday weeks W0 26 Jan-1 Feb, W1 2-8 Feb, W2 9-15 Feb, W3 16-22 Feb,
W4 23 Feb-1 Mar. Every worker earns 1 shift a day at Rs 500.

Run via: DATABASE_URL="" DB_TEST_NAME=test_uktex_<you> python manage.py test api.tests_production_period_pages --keepdb
"""

import io
from datetime import date, timedelta
from importlib import import_module

from django.apps import apps as django_apps
from django.db import IntegrityError, transaction
from django.utils import timezone

from . import production_period_workflow as wf
from .models import (
    MissedPayroll,
    Payroll,
    ProductionMissedMove,
    ProductionPaymentBankExport,
    ProductionPaymentBatch,
    ProductionPaymentBatchRow,
    ProductionPeriodClose,
    ProductionPeriodConfirm,
    Role,
    StaffPayrollStanding,
)
from .payroll_month_workflow import employee_sees_paid
from .tests_production_cycles import _hr, _row, _shifts, _worker
from .tests_production_period_workflow import RATE, WorkflowTestCase, period_body, query

D = date
W0 = (D(2026, 1, 26), D(2026, 2, 1))
W1 = (D(2026, 2, 2), D(2026, 2, 8))
W2 = (D(2026, 2, 9), D(2026, 2, 15))
W3 = (D(2026, 2, 16), D(2026, 2, 22))
BASE = "/api/payroll/production"
BANK = {"bank_account": "123456789012", "bank_ifsc": "HDFC0000001", "bank_name": "HDFC"}


def _sheet_codes(content: bytes, first_row: int, column: int) -> list[str]:
    from openpyxl import load_workbook

    ws = load_workbook(io.BytesIO(content)).active
    return [
        str(ws.cell(row=r, column=column).value)
        for r in range(first_row, ws.max_row + 1)
        if ws.cell(row=r, column=column).value
    ]


class PagesTestCase(WorkflowTestCase):
    def setUp(self):
        super().setUp()
        self.n = 0

    def worker(self, code=None, **kw):
        self.n += 1
        emp = _worker(code or f"PP{self.n}", cycle=kw.pop("cycle", "weekly"), **{**BANK, **kw})
        _shifts(emp, W0[0], D(2026, 3, 9))
        return emp

    # ── the API ──

    def gen_period(self, period, *emps, regenerate=False, expect=201):
        body = period_body("weekly", period, regenerate=regenerate)
        if emps:
            body["employeeIds"] = [e.id for e in emps]
        r = self.post(f"{BASE}/generate", body)
        self.assertEqual(r.status_code, expect, r.content)
        return r.json()

    def confirm(self, cycle, period, headers=None):
        return self.post(f"{BASE}/period-confirm", period_body(cycle, period), headers)

    def done(self, period):
        """Confirm and Payroll Done (both must work)."""
        self.assertEqual(self.confirm("weekly", period).status_code, 201)
        r = self.post(f"{BASE}/period-finalize", period_body("weekly", period))
        self.assertEqual(r.status_code, 201, r.content)

    def pay(self, period, paid_on="2026-03-09"):
        return self.post(f"{BASE}/period-paid", {**period_body("weekly", period), "paidOn": paid_on})

    def hold(self, period, *emps, hold=True, reason="Documents pending", headers=None):
        body = period_body("weekly", period, employeeIds=[e.id for e in emps], hold=hold, reason=reason)
        return self.post(f"{BASE}/hold-workers", body, headers)

    def page(self, name, period):
        r = self.get(f"{BASE}/period-pages/{name}?{query('weekly', period)}")
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()

    def codes(self, period):
        r = self.get(f"{BASE}?{query('weekly', period)}")
        return sorted(row["employeeCode"] for row in r.json())

    def status(self, period):
        return self.get(f"{BASE}/period-workflow?{query('weekly', period)}").json()

    def row(self, emp, period):
        return Payroll.objects.get(employee=emp, period_start=period[0], period_end=period[1])

    def missed(self, action, *emps, **extra):
        body = {"kind": "production", "month": 2, "year": 2026, "employeeIds": [e.id for e in emps], **extra}
        r = self.post(f"/api/missed-payroll/{action}", body)
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()

    def move(self, period, origin, *emps):
        body = {
            "kind": "production",
            **period_body("weekly", period),
            "employeeIds": [e.id for e in emps],
            "from": origin,
        }
        return self.post("/api/missed-payroll/move", body)


# ─────────────────────────────────────────────────────────────────────────────
#  1. Confirm / Undo confirm, Payroll Done, Unlock back to Confirmed
# ─────────────────────────────────────────────────────────────────────────────


class ConfirmTests(PagesTestCase):
    def setUp(self):
        super().setUp()
        self.a, self.b = self.worker("CA"), self.worker("CB")
        self.gen_period(W1)

    def test_confirm_clears_every_row_freezes_the_period_and_undo_needs_a_reason(self):
        before = self.status(W1)
        self.assertEqual(
            (before["state"], before["can"]["confirm"], before["can"]["finalize"]), ("generated", True, False)
        )
        self.assertIn("Confirm", " ".join(before["finalizeBlockers"]))
        r = self.confirm("weekly", W1)
        self.assertEqual(r.status_code, 201, r.content)
        body = r.json()
        self.assertEqual((body["state"], body["confirmed"], body["frozen"]), ("confirmed", True, True))
        self.assertEqual(body["confirmSnapshot"]["clearedNow"], 2)
        rows = Payroll.objects.filter(period_start=W1[0])
        self.assertEqual(set(rows.values_list("status", flat=True)), {"paid"})  # Cleared
        self.assertEqual(set(rows.values_list("payment_status", flat=True)), {"not_paid"})  # not paid
        self.assertEqual(self.confirm("weekly", W1).status_code, 409)  # once
        # frozen: no generate, adjust, Mark as Cleared, Excess, Hold or Add
        row = self.row(self.a, W1)
        self.assertEqual(self.gen_period(W1, regenerate=True, expect=409)["error"][:6], "Weekly")
        self.assertEqual(self.patch_(f"{BASE}/{row.pk}", {"deductions": 10}).status_code, 409)
        self.assertEqual(self.patch_(f"{BASE}/{row.pk}", {"status": "pending"}).status_code, 409)
        self.assertEqual(self.hold(W1, self.a).status_code, 409)
        add = self.post(f"{BASE}/add-workers", period_body("weekly", W1, employeeIds=[self.a.id]))
        self.assertEqual(add.status_code, 409)
        from .payroll_excess import Scope

        self.assertTrue(Scope.production("weekly", *W1).locked())
        self.assertIn("confirmed", Scope.production("weekly", *W1).locked_message())
        # Undo confirm needs a reason; then the period is open again (the rows stay Cleared)
        self.assertEqual(self.post(f"{BASE}/period-unconfirm", period_body("weekly", W1)).status_code, 400)
        r = self.post(f"{BASE}/period-unconfirm", period_body("weekly", W1, reason="Two workers' days corrected"))
        self.assertEqual((r.status_code, r.json()["state"]), (200, "generated"))
        self.assertFalse(ProductionPeriodConfirm.objects.exists())
        self.assertEqual(self.gen_period(W1, regenerate=True)["generated"], 2)

    def test_payroll_done_needs_confirm_and_unlock_goes_back_to_confirmed(self):
        r = self.post(f"{BASE}/period-finalize", period_body("weekly", W1))
        self.assertEqual(r.status_code, 409)
        self.assertIn("Confirm", r.json()["error"])
        self.done(W1)
        status = self.status(W1)
        self.assertEqual(
            (status["state"], status["can"]["unconfirm"], status["can"]["unlock"]), ("finalized", False, True)
        )
        refused = self.post(f"{BASE}/period-unconfirm", period_body("weekly", W1, reason="Too late now"))
        self.assertEqual(refused.status_code, 409)
        r = self.post(f"{BASE}/period-unlock", period_body("weekly", W1, reason="Attendance corrected"))
        self.assertEqual((r.status_code, r.json()["state"], r.json()["confirmed"]), (200, "confirmed", True))
        # a period finalized before Confirm existed is unlocked to Confirmed too
        ProductionPeriodConfirm.objects.all().delete()
        ProductionPeriodClose.objects.create(
            cycle="weekly", period_start=W1[0], period_end=W1[1], finalized_at=timezone.now(), finalized_by="old"
        )
        r = self.post(f"{BASE}/period-unlock", period_body("weekly", W1, reason="Attendance corrected"))
        self.assertEqual(r.json()["state"], "confirmed")
        self.assertTrue(ProductionPeriodConfirm.objects.get().snapshot["fromUnlock"])

    def test_confirm_is_for_a_whole_company_login_with_the_confirm_key(self):
        from .models import Branch

        unit = Branch.objects.create(name="Unit", code="U9")
        role = Role.objects.create(name="Unit prod", permissions={"production_payroll": "edit"})
        self.assertEqual(self.confirm("weekly", W1, _hr("pp_unit", False, role, unit)).status_code, 403)
        no_key = Role.objects.create(
            name="No confirm", permissions={"production_payroll": "edit", "production_payroll.confirm": "hidden"}
        )
        self.assertEqual(self.confirm("weekly", W1, _hr("pp_nokey", False, no_key)).status_code, 403)
        self.assertFalse(ProductionPeriodConfirm.objects.exists())


# ─────────────────────────────────────────────────────────────────────────────
#  2. Hold until Unhold
# ─────────────────────────────────────────────────────────────────────────────


class HoldTests(PagesTestCase):
    def setUp(self):
        super().setUp()
        self.a, self.b = self.worker("HA"), self.worker("HB")
        self.gen_period(W1)

    def test_a_hold_lasts_until_unhold_and_the_engine_never_releases_it(self):
        r = self.hold(W1, self.a)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual((r.json()["employees"], r.json()["rowsChanged"]), (1, 1))
        standing = StaffPayrollStanding.objects.get(employee=self.a)
        self.assertEqual((standing.hold, standing.hold_from, standing.hold_reason), (True, W1[0], "Documents pending"))
        # out of This Period, its statement and its totals
        self.assertEqual(self.codes(W1), ["HB"])
        statement = self.get(f"{BASE}/salary-statement?{query('weekly', W1)}").json()
        self.assertEqual(statement["counts"]["employees"], 1)
        counts = self.page("counts", W1)
        self.assertEqual((counts["thisPeriod"], counts["hold"]), (1, 1))
        held = self.page("hold", W1)
        self.assertEqual([r["code"] for r in held["rows"]], ["HA"])
        self.assertTrue(held["rows"][0]["untilUnhold"])
        self.assertEqual(held["netTotal"], float(RATE * 7))
        # generating again keeps it held, and the next period is held as soon as it is generated
        self.gen_period(W1, regenerate=True)
        self.assertTrue(self.row(self.a, W1).on_hold)
        self.assertEqual([r["code"] for r in self.page("hold", W2)["rows"]], ["HA"])
        self.assertTrue(self.page("hold", W2)["rows"][0]["notWorkedOut"])
        self.gen_period(W2)
        self.assertTrue(self.row(self.a, W2).on_hold)
        self.assertEqual(self.codes(W2), ["HB"])
        # Unhold from W2 on: W2 comes back, W1 (an earlier period) stays held
        r = self.hold(W2, self.a, hold=False)
        self.assertEqual(r.json()["rowsChanged"], 1)
        self.assertFalse(self.row(self.a, W2).on_hold)
        self.assertTrue(self.row(self.a, W1).on_hold)
        self.assertEqual(self.codes(W2), ["HA", "HB"])
        self.assertFalse(StaffPayrollStanding.objects.get(employee=self.a).hold)
        self.gen_period(W3)
        self.assertFalse(self.row(self.a, W3).on_hold)

    def test_a_frozen_later_period_keeps_its_row_and_hold_and_add_need_an_open_period(self):
        self.gen_period(W2)
        self.done(W2)
        r = self.hold(W1, self.a)
        self.assertEqual((r.json()["rowsChanged"], r.json()["keptFrozen"]), (1, 1))
        self.assertFalse(self.row(self.a, W2).on_hold)  # W2 was finalized before the hold
        self.assertEqual(self.hold(W2, self.b).status_code, 409)
        self.assertEqual(self.hold(W2, self.a, hold=False).status_code, 409)
        # W2's Hold page still lists A (held by their standing), with the row that stayed in This Period
        row = next(r for r in self.page("hold", W2)["rows"] if r["code"] == "HA")
        self.assertFalse(row["payroll"]["onHold"])
        self.assertFalse(row["canMove"])
        self.assertIn("regular payroll pays", row["moveProblem"])

    def test_a_month_already_finalized_on_missed_payroll_cannot_be_held_again(self):
        MissedPayroll.objects.create(employee=self.a, kind="production", month=2, year=2026, status="done", figures={})
        r = self.hold(W1, self.a, self.b)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual([x["employeeCode"] for x in r.json()["refused"]], ["HA"])
        self.assertIn("already done on Missed Payroll", r.json()["refused"][0]["reason"])
        self.assertFalse(self.row(self.a, W1).on_hold)
        self.assertTrue(self.row(self.b, W1).on_hold)

    def test_a_role_without_the_hold_key_cannot_hold(self):
        role = Role.objects.create(
            name="No hold", permissions={"production_payroll": "edit", "production_payroll.hold": "hidden"}
        )
        self.assertEqual(self.hold(W1, self.a, headers=_hr("pp_nohold", False, role)).status_code, 403)
        self.assertFalse(self.row(self.a, W1).on_hold)


# ─────────────────────────────────────────────────────────────────────────────
#  3. The pages and their counts
# ─────────────────────────────────────────────────────────────────────────────


class PageListTests(PagesTestCase):
    def setUp(self):
        super().setUp()
        self.a = self.worker("LA")
        self.joiner = self.worker("LJ", join_date="2026-02-04")
        self.no_rate = self.worker("LS", per_shift=None)
        self.paid_elsewhere = self.worker("LP")
        # every day of W1 is already paid by a FINAL row of another period (paid): nothing left to pay in W1
        _row(self.paid_elsewhere, D(2026, 1, 29), D(2026, 2, 11), cycle="biweekly", payment_status="paid")
        self.gone = self.worker("LF", status="inactive")
        self.idle = _worker("LG", cycle="weekly", status="inactive")  # inactive, no work
        self.gen_period(W1)

    def test_new_joiners_wait_until_added(self):
        page = self.page("new-joiners", W1)
        self.assertEqual([r["code"] for r in page["rows"]], ["LJ"])
        row = page["rows"][0]
        self.assertEqual(
            (row["parkedReason"], row["joinedOn"], row["days"]["eligibleDays"]), ("new_joiner", "2026-02-04", 7)
        )
        self.assertTrue(row["canAdd"])
        self.assertNotIn("LJ", self.codes(W1))
        r = self.post(f"{BASE}/add-workers", period_body("weekly", W1, employeeIds=[self.joiner.id, self.a.id]))
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual([a["employeeCode"] for a in r.json()["added"]], ["LJ"])
        self.assertEqual([x["employeeCode"] for x in r.json()["refused"]], ["LA"])
        self.assertIn("LJ", self.codes(W1))
        self.assertEqual(self.page("new-joiners", W1)["addedCount"], 1)

    def test_skipped_and_why(self):
        page = self.page("skipped", W1)
        by_code = {r["code"]: r for r in page["rows"]}
        self.assertEqual(set(by_code), {"LS", "LP"})
        self.assertEqual(by_code["LS"]["reasonCode"], "no_salary")
        self.assertEqual(by_code["LP"]["reasonCode"], "already_paid")
        self.assertIn("Already paid", by_code["LP"]["reason"])
        # never generated: nobody is skipped yet
        never = self.page("skipped", W2)
        self.assertEqual((never["generated"], never["rows"]), (False, []))

    def test_not_included_and_relevant(self):
        page = self.page("not-included", W1)
        by_code = {r["code"]: r for r in page["rows"]}
        self.assertEqual(set(by_code), {"LF", "LG"})
        self.assertTrue(by_code["LF"]["relevant"])
        self.assertEqual(by_code["LF"]["daysWorked"], 7)
        self.assertFalse(by_code["LG"]["relevant"])
        self.assertEqual(page["relevantCount"], 1)

    def test_counts_and_move_only_after_payroll_done(self):
        counts = self.page("counts", W1)
        self.assertEqual(
            (counts["thisPeriod"], counts["hold"], counts["newJoiners"], counts["skipped"], counts["notIncluded"]),
            (1, 0, 1, 2, 2),
        )
        before = {r["code"]: r for r in self.page("not-included", W1)["rows"]}
        self.assertFalse(before["LF"]["canMove"])
        self.assertIn("Finalize", before["LF"]["moveProblem"])
        self.assertEqual(self.move(W1, "not_included", self.gone).status_code, 409)
        self.done(W1)
        after = {r["code"]: r for r in self.page("not-included", W1)["rows"]}
        self.assertTrue(after["LF"]["canMove"])
        self.assertFalse(after["LG"]["canMove"])
        self.assertIn("Nothing to pay", after["LG"]["moveProblem"])
        self.assertTrue({r["code"]: r for r in self.page("new-joiners", W1)["rows"]}["LJ"]["canMove"])


# ─────────────────────────────────────────────────────────────────────────────
#  4. Payment batches
# ─────────────────────────────────────────────────────────────────────────────


class BatchTests(PagesTestCase):
    def setUp(self):
        super().setUp()
        self.a, self.b = self.worker("BA"), self.worker("BB", bank_account="", bank_ifsc="")
        self.held = self.worker("BH")
        self.gen_period(W1)
        self.hold(W1, self.held)
        self.done(W1)

    def test_mark_as_paid_makes_one_batch_of_exactly_the_rows_it_paid(self):
        r = self.pay(W1)
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual((body["state"], body["workersPaid"], body["batch"]["code"]), ("paid", 2, "PPB-W-2026-02-001"))
        batch = ProductionPaymentBatch.objects.get()
        self.assertEqual(
            sorted(batch.rows.values_list("employee__employee_code", flat=True)), ["BA", "BB"]
        )  # never the held worker
        self.assertEqual((batch.employee_count, batch.total_net, batch.paid_on), (2, RATE * 14, D(2026, 3, 9)))
        self.assertFalse(self.row(self.held, W1).payment_status == Payroll.PAYMENT_PAID)
        # a double click: refused, nothing paid or batched twice
        self.assertEqual(self.pay(W1).status_code, 409)
        self.assertEqual((ProductionPaymentBatch.objects.count(), ProductionPaymentBatchRow.objects.count()), (1, 2))
        # and the database itself refuses a row in two batches
        other = ProductionPaymentBatch.objects.create(
            cycle="weekly", period_start=W1[0], period_end=W1[1], month=2, year=2026, seq=9, code="PPB-W-X"
        )
        with self.assertRaises(IntegrityError), transaction.atomic():
            ProductionPaymentBatchRow.objects.create(batch=other, payroll=self.row(self.a, W1), employee=self.a)
        status = self.status(W1)
        self.assertEqual([b["code"] for b in status["batches"]], ["PPB-W-2026-02-001"])  # an empty batch is not listed
        # paid: locked for good
        self.assertIn("locked for good", status["unlockBlocked"])

    def test_batches_are_numbered_per_cycle_and_month(self):
        self.pay(W1)
        self.gen_period(W2)
        self.done(W2)
        self.assertEqual(self.pay(W2).json()["batch"]["code"], "PPB-W-2026-02-002")
        listed = self.get(f"{BASE}/batches?cycle=weekly&month=2&year=2026").json()["batches"]
        self.assertEqual([b["code"] for b in listed], ["PPB-W-2026-02-002", "PPB-W-2026-02-001"])
        one = self.get(f"{BASE}/batches?{query('weekly', W2)}").json()["batches"]
        self.assertEqual([b["code"] for b in one], ["PPB-W-2026-02-002"])

    def test_the_bank_file_is_per_batch_and_every_download_is_logged(self):
        batch_id = self.pay(W1).json()["batch"]["id"]
        check = self.get(f"{BASE}/batch/bank-check?id={batch_id}").json()
        self.assertEqual([x["code"] for x in check["included"]], ["BA"])
        self.assertEqual(check["leftOut"][0]["reason"], "No bank account number")
        self.assertEqual(check["total"], float(RATE * 7))
        for _ in range(2):
            r = self.get(f"{BASE}/batch/download/bank-file?id={batch_id}")
            self.assertEqual(r.status_code, 200)
            self.assertIn("PPB-W-2026-02-001", r["Content-Disposition"])
            self.assertEqual(_sheet_codes(r.content, 3, 3), ["BA"])
        # downloading again only adds history: no new batch, no row changes
        self.assertEqual(ProductionPaymentBankExport.objects.filter(batch_id=batch_id).count(), 2)
        self.assertEqual(ProductionPaymentBatch.objects.count(), 1)
        detail = self.get(f"{BASE}/batch?id={batch_id}").json()
        self.assertEqual((len(detail["rows"]), detail["bankExports"], len(detail["exports"])), (2, 2, 2))
        self.assertEqual(self.get(f"{BASE}/batch?id=999999").status_code, 404)

    def test_the_statements_of_a_batch(self):
        batch_id = self.pay(W1).json()["batch"]["id"]
        statement = self.get(f"{BASE}/batch/statement?id={batch_id}").json()
        self.assertEqual(statement["counts"]["employees"], 2)
        self.assertIn("PPB-W-2026-02-001", statement["title"])
        self.assertEqual(statement["total"]["values"]["net"], float(RATE * 14))
        pdf = self.get(f"{BASE}/batch/download/statement?id={batch_id}&fmt=pdf")
        self.assertEqual((pdf.status_code, pdf["Content-Type"]), (200, "application/pdf"))
        xlsx = self.get(f"{BASE}/batch/download/statement?id={batch_id}&fmt=xlsx")
        self.assertIn("spreadsheetml", xlsx["Content-Type"])
        report = self.get(f"{BASE}/batch/download/report?id={batch_id}")
        self.assertEqual(_sheet_codes(report.content, 5, 1), ["BA", "BB"])

    def test_a_unit_login_sees_only_batches_with_its_people(self):
        from .models import Branch

        batch_id = self.pay(W1).json()["batch"]["id"]
        unit = Branch.objects.create(name="Far unit", code="FU")
        role = Role.objects.create(name="Unit batches", permissions={"production_payroll": "view"})
        far = _hr("pp_far", False, role, unit)
        self.assertEqual(self.get(f"{BASE}/batch?id={batch_id}", far).status_code, 404)
        self.assertEqual(self.get(f"{BASE}/batches?{query('weekly', W1)}", far).json()["batches"], [])


class BatchBackfillTests(PagesTestCase):
    def test_the_rows_of_periods_already_paid_get_their_batches(self):
        self.worker("FA")
        b = self.worker("FB")
        self.gen_period(W1)
        self.gen_period(W2)
        now = timezone.now()
        for period, by in ((W1, "Meena"), (W2, wf.NOTE_BACKFILL)):
            ProductionPeriodClose.objects.create(
                cycle="weekly",
                period_start=period[0],
                period_end=period[1],
                finalized_at=now,
                paid_at=now,
                paid_by=by,
                paid_on=D(2026, 3, 9),
            )
            Payroll.objects.filter(period_start=period[0]).update(
                payment_status="paid", payment_paid_at=now, payment_paid_by=by
            )
        # a row paid by a later, separate payment of W1 gets a batch of its own
        Payroll.objects.filter(employee=b, period_start=W1[0]).update(
            payment_paid_at=now + timedelta(hours=2), payment_paid_by="Ravi"
        )
        migration = import_module("api.migrations.0214_production_period_pages")
        migration.backfill(django_apps, None)
        batches = list(ProductionPaymentBatch.objects.order_by("seq"))
        self.assertEqual([x.code for x in batches], ["PPB-W-2026-02-001", "PPB-W-2026-02-002", "PPB-W-2026-02-003"])
        self.assertEqual([x.employee_count for x in batches], [1, 2, 1])
        self.assertEqual(ProductionPaymentBatchRow.objects.count(), 4)
        migration.backfill(django_apps, None)  # again: nothing new
        self.assertEqual(ProductionPaymentBatch.objects.count(), 3)


# ─────────────────────────────────────────────────────────────────────────────
#  5. Move to Missed Payroll: a worker held in several periods of one month is paid once, there
# ─────────────────────────────────────────────────────────────────────────────


class MissedInterplayTests(PagesTestCase):
    def setUp(self):
        super().setUp()
        self.a = self.worker("MA")
        self.h = self.worker("MH")
        self.gen_period(W1)
        self.hold(W1, self.h)
        self.gen_period(W2)
        self.gen_period(W3)

    def test_held_days_are_paid_once_through_missed_payroll(self):
        for period in (W1, W2, W3):
            self.assertTrue(self.row(self.h, period).on_hold)
        self.done(W1)
        # held, not moved: Missed Payroll never pays a held salary on its own
        self.assertEqual(self.move(W2, "hold", self.h).status_code, 409)  # W2 not finalized
        r = self.move(W1, "hold", self.h)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual((len(r.json()["moved"]), r.json()["month"]), (1, 2))
        entry = MissedPayroll.objects.get(employee=self.h, kind="production")
        self.assertEqual((entry.status, entry.category, entry.moved_from), ("moved", "on_hold", "hold"))
        self.assertEqual(
            self.move(W1, "hold", self.h).json()["skipped"][0]["reason"],
            "Already moved to Missed Payroll from this period.",
        )
        # W1 cannot be unlocked any more (someone of it was moved)
        r = self.post(f"{BASE}/period-unlock", period_body("weekly", W1, reason="Recheck"))
        self.assertEqual(r.status_code, 409)
        self.assertIn("moved to Missed Payroll", r.json()["error"])
        # the month waits for the other periods holding the worker's salary
        out = self.missed("generate", self.h)
        self.assertIn("not finalized", out["skipped"][0]["reason"])
        self.done(W2)
        self.done(W3)
        hold_row = next(r for r in self.page("hold", W2)["rows"] if r["code"] == "MH")
        self.assertTrue(hold_row["canMove"])  # another period of the month: it joins the same entry
        self.assertEqual(self.move(W2, "hold", self.h).status_code, 200)
        self.assertEqual(ProductionMissedMove.objects.filter(entry=entry).count(), 2)
        out = self.missed("generate", self.h)
        self.assertEqual(out["skipped"], [], out)
        entry.refresh_from_db()
        parts = entry.figures["parts"]
        held_ids = {self.row(self.h, p).id for p in (W1, W2, W3)}
        self.assertEqual({p["replaces"] for p in parts if p["replaces"]}, held_ids)
        # three held weeks + the month's days no payroll paid (1 Feb and 23-28 Feb): 28 days
        self.assertEqual(entry.gross, RATE * 28)
        self.assertEqual(self.missed("clear", self.h)["refused"], [])
        self.assertEqual(self.missed("done", self.h)["refused"], [])
        for period in (W1, W2, W3):
            row = self.row(self.h, period)
            self.assertEqual((row.source, row.on_hold), (Payroll.SOURCE_MISSED_PAYROLL, False))
            self.assertIn(row.id, held_ids)  # replaced in place, never a second row
        self.assert_never_paid_twice(self.h)
        paid = self.missed("paid", self.h, paidOn="2026-03-09")
        self.assertEqual(paid["batch"]["code"], "MPB-P-2026-02-001")
        self.assertEqual(
            set(Payroll.objects.filter(employee=self.h).values_list("payment_status", flat=True)), {"paid"}
        )
        # the regular period's Mark as Paid never pays (or batches) a Missed Payroll row
        self.assertEqual(self.pay(W2).json()["workersPaid"], 1)
        self.assertEqual(
            list(ProductionPaymentBatchRow.objects.values_list("employee__employee_code", flat=True)), ["MA"]
        )
        self.assertNotIn("MH", self.codes(W2))
        # the month is paid there: nobody moves the worker again
        later = self.move(W3, "hold", self.h).json()["skipped"][0]["reason"]
        self.assertIn("Already paid", later)
        self.assert_never_paid_twice(self.h)

    def test_a_held_salary_is_never_paid_on_missed_payroll_without_a_move(self):
        for period in (W1, W2, W3):
            self.done(period)
        rows = {
            r["code"]: r
            for r in self.get("/api/missed-payroll/employees?kind=production&month=2&year=2026").json()["employees"]
        }
        self.assertFalse(rows["MH"]["canGenerate"])
        self.assertIn("move them here", rows["MH"]["cannotGenerate"])
        self.assertIn("move them here", self.missed("generate", self.h)["skipped"][0]["reason"])
        self.assertFalse(MissedPayroll.objects.filter(employee=self.h).exists())


# ─────────────────────────────────────────────────────────────────────────────
#  6. What the worker's app calls Paid
# ─────────────────────────────────────────────────────────────────────────────


class EmployeeSidePaidTests(PagesTestCase):
    def test_cleared_by_confirm_is_not_paid_and_mark_as_paid_is(self):
        a = self.worker("EA")
        self.gen_period(W1)
        self.done(W1)
        row = self.row(a, W1)
        self.assertEqual(row.status, Payroll.STATUS_PAID)  # Cleared by Confirm
        self.assertFalse(employee_sees_paid(row))
        self.pay(W1)
        row.refresh_from_db()
        self.assertTrue(employee_sees_paid(row))
        # a legacy week-number production row (no period) keeps its old rule
        legacy = Payroll(employee=a, salary_mode="shift", month=1, year=2026, week_number=2, status="paid")
        self.assertTrue(employee_sees_paid(legacy))
