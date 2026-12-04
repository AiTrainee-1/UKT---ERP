"""HR -> Payroll -> Missed Payroll: the figures are exactly the regular engines' (worked out and rolled back), Generate /
Clear / Done / Paid, Done writing the month's row (a held row replaced, never a second row), production paying only days
no payroll pays, rights and the three files.

Staff (owner 2026-12-03): Move to Missed Payroll from Staff Payroll -> Hold / New Joiners / Skipped / Not Included once the
month is finalized; the staff list is those entries only; Generate turns a moved entry into figures; Remove puts the
person back on their Staff Payroll page; a Done (Finalize) row is paid separately and never in the month's regular
lists; duplicate salaries are refused (This Month, Mark as Paid, Release & pay, a second row, a second Paid).

Run via: DB_TEST_NAME=test_uktex_missed python manage.py test api.tests_missed_payroll
"""

import importlib
import io
from datetime import date, timedelta
from decimal import Decimal
from unittest import mock

from django.db import transaction
from django.test import TestCase
from django.utils import timezone

from . import payroll_month_workflow as month_workflow
from . import production_coverage as coverage
from .attendance_final import _holiday_dates_for_month
from .missed_payroll import engine, service
from .models.missed_payroll import MissedPayrollBankExport, MissedPayrollBatch
from .models import (
    Advance,
    AdvanceRepayment,
    Branch,
    Department,
    Employee,
    HRUser,
    MissedPayroll,
    Notification,
    Payroll,
    Role,
    SalarySlip,
)
from .payroll_statement_views import _workflow_remarks
from .payroll_views import MISSED_PAYROLL_OWNS, PayrollSkip, _generate_staff_payroll
from .permission_registry import resolve_module
from .tests_payroll_engine import MONTH, WORKING_DAYS, YEAR, _configure, _day, _present_all, _production, _staff
from .tests_salary_slip_center import _payroll_figures, _token

URL = "/api/missed-payroll/"
# the Staff Payroll page each test employee is moved from
ORIGIN = {
    "MPA": "skipped",
    "MPB": "skipped",
    "MPC": "new_joiners",
    "MPD": "hold",
    "MPE": "skipped",
    "MPF": "not_included",
}


class _Base(TestCase):
    def setUp(self):
        _configure(
            staff_pf_rules=[],
            staff_esi_rules=[],
            late_free_allowance=3,
            permission_monthly_cap=3,
            attendance_mode="simple",
        )
        self.addCleanup(_holiday_dates_for_month.cache_clear)
        _holiday_dates_for_month.cache_clear()
        # the paid notification runs at once in tests (it waits for the commit and a thread otherwise)
        pin = mock.patch.object(month_workflow, "run_in_background", lambda job, name: job())
        pin.start()
        self.addCleanup(pin.stop)
        self.head = Branch.objects.create(name="MP Head Office", code="MP_HO", is_head_office=True)
        self.unit = Branch.objects.create(name="MP Unit 7", code="Unit7")
        dept = Department.objects.create(name="ACCOUNTS", branch=self.head)
        self.admin = HRUser.objects.create(username="mp_admin", password_hash="x", is_super_admin=True)
        bank = {"bank_account": "123456789012", "bank_ifsc": "HDFC0000001", "bank_name": "HDFC"}
        # A: skipped (no payroll of the month); B: no salary; C: a new joiner (no row); D: worked out, then on Hold;
        # E: in This Month (the regular payroll pays them); F: inactive
        self.a = _staff(code="MPA", salary="26000.00", branch=self.head, department=dept, **bank)
        self.b = _staff(code="MPB", salary="0", branch=self.head)
        self.c = _staff(code="MPC", salary="22000.00", branch=self.unit, join_date=date(YEAR, MONTH, 10).isoformat())
        self.d = _staff(code="MPD", salary="20000.00", branch=self.head, **bank)
        self.e = _staff(code="MPE", salary="21000.00", branch=self.head)
        self.f = _staff(code="MPF", salary="19000.00", branch=self.head)
        for emp in (self.a, self.b, self.c, self.d, self.e, self.f):
            _present_all(emp)
        Employee.objects.filter(pk=self.f.pk).update(status="inactive")
        self.f.refresh_from_db()
        _generate_staff_payroll(self.d, MONTH, YEAR)
        Payroll.objects.filter(employee=self.d).update(on_hold=True, hold_changed_by="Meena")
        _generate_staff_payroll(self.e, MONTH, YEAR)
        self.auth = _token(self.admin)

    def get(self, path, auth=None, **params):
        return self.client.get(URL + path, params, **(auth or self.auth))

    def post(self, path, body, auth=None):
        return self.client.post(URL + path, body, content_type="application/json", **(auth or self.auth))

    def act(self, action, *emps, kind="staff", auth=None, **extra):
        body = {"kind": kind, "month": MONTH, "year": YEAR, "employeeIds": [e.id for e in emps], **extra}
        return self.post(action, body, auth)

    def finalize(self):
        if not month_workflow.is_locked(MONTH, YEAR):
            month_workflow.finalize(MONTH, YEAR, "Meena")

    def move(self, origin, *emps, auth=None):
        self.finalize()
        body = {"month": MONTH, "year": YEAR, "employeeIds": [e.id for e in emps], "from": origin}
        return self.post("move", body, auth)

    def moved(self, *emps):
        """Each employee moved from their own page (ORIGIN)."""
        for emp in emps:
            r = self.move(ORIGIN[emp.employee_code], emp)
            self.assertEqual(r.status_code, 200, r.content)
            self.assertEqual(r.json()["skipped"], [], emp.employee_code)

    def rows(self, kind="staff", auth=None):
        r = self.get("employees", auth=auth, kind=kind, month=MONTH, year=YEAR)
        self.assertEqual(r.status_code, 200, r.content)
        return {row["code"]: row for row in r.json()["employees"]}

    def entry(self, emp, kind="staff"):
        return MissedPayroll.objects.get(employee=emp, kind=kind, month=MONTH, year=YEAR)

    def through_cleared(self, emp):
        self.moved(emp)
        self.assertEqual(self.act("generate", emp).json()["skipped"], [])
        self.assertEqual(self.act("clear", emp).json()["refused"], [])

    def through_done(self, emp, kind="staff"):
        if kind == "staff":
            self.through_cleared(emp)
        else:
            self.assertEqual(self.act("generate", emp, kind=kind).json()["skipped"], [])
            self.assertEqual(self.act("clear", emp, kind=kind).json()["refused"], [])
        r = self.act("done", emp, kind=kind)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["refused"], [])
        return self.entry(emp, kind)


class MoveTests(_Base):
    def test_the_month_must_be_finalized_first(self):
        body = {"month": MONTH, "year": YEAR, "employeeIds": [self.a.id], "from": "skipped"}
        r = self.post("move", body)
        self.assertEqual(r.status_code, 409)
        self.assertIn("Finalize", r.json()["error"])
        self.assertFalse(MissedPayroll.objects.exists())

    def test_each_page_gives_its_category_and_nothing_is_worked_out(self):
        self.moved(self.a, self.b, self.c, self.d, self.f)
        got = {
            m.employee.employee_code: (m.category, m.moved_from, m.status)
            for m in MissedPayroll.objects.select_related("employee")
        }
        self.assertEqual(
            got,
            {
                "MPA": ("not_generated", "skipped", "moved"),
                "MPB": ("no_salary", "skipped", "moved"),
                "MPC": ("new_joiner", "new_joiners", "moved"),
                "MPD": ("on_hold", "hold", "moved"),
                "MPF": ("inactive", "not_included", "moved"),
            },
        )
        held = Payroll.objects.get(employee=self.d)
        d = self.entry(self.d)
        self.assertEqual((d.replaces_id, d.figures, d.net, d.moved_by), (held.id, {}, Decimal("0"), "mp_admin"))
        self.assertIsNotNone(d.moved_at)

    def test_this_month_twice_and_the_wrong_page_are_refused(self):
        self.moved(self.a)
        r = self.move("skipped", self.a, self.e).json()
        reasons = {s["employeeCode"]: s["reason"] for s in r["skipped"]}
        self.assertIn("Already on the Missed Payroll page", reasons["MPA"])
        self.assertIn("In This Month", reasons["MPE"])
        self.assertIn("Not Included", self.move("skipped", self.f).json()["skipped"][0]["reason"])
        self.assertIn("inactive employees", self.move("not_included", self.c).json()["skipped"][0]["reason"])
        self.assertEqual(MissedPayroll.objects.count(), 1)

    def test_someone_already_paid_is_never_moved(self):
        self.finalize()
        month_workflow.release_and_pay(Payroll.objects.get(employee=self.d), "Meena")
        out = self.move("hold", self.d).json()
        self.assertEqual(out["moved"], [])
        self.assertIn("paid", out["skipped"][0]["reason"])


class StaffListTests(_Base):
    def test_the_list_is_the_moved_people_only(self):
        self.finalize()
        self.assertEqual(self.rows(), {})  # nobody is classified automatically any more
        self.moved(self.a, self.d, self.f)
        r = self.get("employees", kind="staff", month=MONTH, year=YEAR).json()
        rows = {row["code"]: row for row in r["employees"]}
        self.assertEqual(set(rows), {"MPA", "MPD", "MPF"})
        d = rows["MPD"]
        self.assertEqual((d["movedFrom"], d["movedFromLabel"], d["category"]), ("hold", "Hold", "on_hold"))
        self.assertIn("on hold", d["reason"])
        self.assertEqual(d["detail"], "Held by Meena.")
        self.assertEqual((d["entry"]["status"], d["entry"]["net"], d["entry"]["generatedAt"]), ("moved", None, None))
        self.assertEqual(d["statusLabel"], "Waiting to generate")
        self.assertTrue(d["canGenerate"])
        self.assertEqual(d["payroll"]["onHold"], True)
        self.assertIn("Inactive", rows["MPF"]["reason"])
        self.assertEqual(r["summary"]["byStatus"]["moved"], 3)
        self.assertEqual(r["summary"]["byMovedFrom"], {"hold": 1, "new_joiners": 0, "skipped": 1, "not_included": 1})
        self.assertEqual(r["mainState"], "finalized")
        self.assertEqual([o["value"] for o in r["movedFrom"]], ["hold", "new_joiners", "skipped", "not_included"])

    def test_no_salary_waits_for_the_salary(self):
        self.moved(self.b)
        row = self.rows()["MPB"]
        self.assertFalse(row["canGenerate"])
        self.assertIn("salary", row["cannotGenerate"])
        self.assertIn("salary not fixed", row["reason"])

    def test_the_permission_key_guards_the_api(self):
        self.assertEqual(resolve_module("missed-payroll/employees"), "missed_payroll")
        self.assertEqual(resolve_module("missed-payroll/move"), "missed_payroll")
        self.assertEqual(resolve_module("missed-payroll/download/bank-file"), "missed_payroll")


class GenerateTests(_Base):
    def test_the_figures_are_the_staff_payrolls_and_nothing_is_saved(self):
        self.moved(self.a)
        payrolls, slips = Payroll.objects.count(), SalarySlip.objects.count()
        r = self.act("generate", self.a)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["skipped"], [])
        entry = self.entry(self.a)
        expected = _payroll_figures(self.a)
        self.assertEqual(entry.net, expected["net"])
        self.assertEqual(Decimal(entry.figures["slip"]["gross_salary"]), expected["gross"])
        self.assertEqual((entry.status, entry.category, entry.replaces_id), ("generated", "not_generated", None))
        self.assertEqual((Payroll.objects.count(), SalarySlip.objects.count()), (payrolls, slips))
        self.assertIsNone(entry.regenerated_at)
        self.assertEqual(self.rows()["MPA"]["entry"]["net"], float(expected["net"]))

    def test_only_people_moved_here_are_generated(self):
        self.finalize()
        out = self.act("generate", self.a).json()
        self.assertEqual(out["generated"], [])
        self.assertIn("move them here", out["skipped"][0]["reason"])
        self.assertFalse(MissedPayroll.objects.exists())

    def test_no_salary_is_refused_with_the_reason(self):
        self.moved(self.b)
        out = self.act("generate", self.b).json()
        self.assertEqual(out["generated"], [])
        self.assertIn("salary", out["skipped"][0]["reason"])
        self.assertEqual(self.entry(self.b).status, "moved")

    def test_again_replaces_a_generated_entry_but_not_a_confirmed_one(self):
        self.moved(self.a)
        self.act("generate", self.a)
        Employee.objects.filter(pk=self.a.pk).update(salary_amount=Decimal("30000.00"))
        self.act("generate", self.a)
        entry = self.entry(self.a)
        self.assertEqual(Decimal(entry.figures["payroll"]["base_salary"]), Decimal("30000.00"))
        self.assertIsNotNone(entry.regenerated_at)
        self.act("clear", self.a)
        out = self.act("generate", self.a).json()
        self.assertIn("Confirmed", out["skipped"][0]["reason"])
        self.act("unclear", self.a)
        self.assertEqual(self.act("generate", self.a).json()["skipped"], [])

    def test_a_held_salary_is_worked_out_to_replace_its_row(self):
        self.moved(self.d)
        self.assertEqual(self.act("generate", self.d).json()["skipped"], [])
        self.assertEqual(self.entry(self.d).replaces_id, Payroll.objects.get(employee=self.d).id)

    def test_not_once_the_regular_payroll_pays_them(self):
        self.moved(self.d)
        Payroll.objects.filter(employee=self.d).update(on_hold=False)  # unheld: in This Month again
        out = self.act("generate", self.d).json()
        self.assertEqual(out["generated"], [])
        self.assertIn("In This Month", out["skipped"][0]["reason"])


class RemoveTests(_Base):
    def test_a_moved_or_generated_person_goes_back_to_their_page(self):
        self.moved(self.a, self.d)
        self.act("generate", self.a)
        out = self.act("discard", self.a, self.d).json()
        self.assertEqual((len(out["done"]), out["refused"]), (2, []))
        self.assertFalse(MissedPayroll.objects.exists())
        held = Payroll.objects.get(employee=self.d)
        self.assertTrue(held.on_hold)  # nothing else changed: still on Hold
        self.assertEqual(self.rows(), {})
        self.moved(self.d)  # and may be moved again

    def test_never_once_confirmed(self):
        self.through_cleared(self.a)
        out = self.act("discard", self.a).json()
        self.assertEqual(out["done"], [])
        self.assertIn("Confirmed", out["refused"][0]["reason"])
        self.assertEqual(self.entry(self.a).status, "cleared")


class DoneTests(_Base):
    def test_done_needs_confirm_first(self):
        self.moved(self.a)
        self.act("generate", self.a)
        out = self.act("done", self.a).json()
        self.assertEqual(out["done"], [])
        self.assertIn("Confirm it first", out["refused"][0]["reason"])

    def test_done_writes_the_row_and_slip_kept_out_of_the_regular_month(self):
        entry = self.through_done(self.a)
        p = Payroll.objects.get(employee=self.a, month=MONTH, year=YEAR)
        self.assertEqual(entry.payroll_id, p.id)
        self.assertEqual(
            (p.source, p.status, p.on_hold, p.payment_status), ("missed_payroll", "paid", False, "not_paid")
        )
        self.assertEqual(p.final_salary, entry.net)
        # separate only (2026-12-03): never in This Month, its totals, the statement or the bank file
        month = month_workflow.staff_month(MONTH, YEAR)
        self.assertFalse(month.filter(month_workflow.MAIN_PAYROLL_Q, pk=p.pk).exists())
        self.assertFalse(month.filter(month_workflow.ON_STATEMENT_Q, pk=p.pk).exists())
        listed = self.client.get("/api/payroll", {"month": MONTH, "year": YEAR}, **self.auth).json()
        self.assertNotIn(p.id, [row["id"] for row in listed])
        self.assertIn(Payroll.objects.get(employee=self.e).id, [row["id"] for row in listed])
        # the employee apps still read the slip
        slip = SalarySlip.objects.get(employee=self.a, month=MONTH, year=YEAR)
        self.assertEqual(slip.net_salary, entry.net)
        self.assertEqual(entry.status, "done")
        row = self.rows()["MPA"]
        self.assertEqual(
            (row["category"], row["entry"]["status"], row["statusLabel"]), ("not_generated", "done", "Finalized")
        )

    def test_a_held_salary_is_recalculated_and_replaced_not_added(self):
        held = Payroll.objects.get(employee=self.d)
        entry = self.through_done(self.d)
        self.assertEqual(entry.replaces_id, held.id)
        self.assertEqual(Payroll.objects.filter(employee=self.d).count(), 1)  # no second row
        held.refresh_from_db()
        self.assertEqual((held.on_hold, held.source, held.status), (False, "missed_payroll", "paid"))
        self.assertEqual(held.final_salary, entry.net)

    def test_a_new_joiner_with_no_row_is_added(self):
        entry = self.through_done(self.c)
        p = Payroll.objects.get(pk=entry.payroll_id)
        self.assertFalse(p.new_joiner_parked)
        self.assertIsNotNone(p.added_to_payroll_at)

    def test_refused_when_the_regular_payroll_pays_them_meanwhile(self):
        self.through_cleared(self.a)
        _generate_staff_payroll(self.a, MONTH, YEAR, allow_locked=True)  # the Staff Payroll paid them after all
        out = self.act("done", self.a).json()
        self.assertEqual(out["done"], [])
        self.assertIn("In This Month", out["refused"][0]["reason"])
        self.assertEqual(self.entry(self.a).status, "cleared")
        self.assertEqual(Payroll.objects.filter(employee=self.a).count(), 1)

    def test_never_a_second_row_of_the_month(self):
        self.through_cleared(self.c)
        _generate_staff_payroll(self.c, MONTH, YEAR, allow_locked=True)
        Payroll.objects.filter(employee=self.c).update(new_joiner_parked=True)  # a row of the month, not in This Month
        out = self.act("done", self.c).json()
        self.assertEqual(out["done"], [])
        self.assertIn("nothing to add", out["refused"][0]["reason"])
        self.assertEqual(Payroll.objects.filter(employee=self.c).count(), 1)

    def test_release_and_pay_is_refused_while_the_held_salary_is_on_this_page(self):
        # (2026-12-03) a salary moved here is paid only here: the Staff Payroll's Release & pay refuses it up front
        self.through_cleared(self.d)
        with self.assertRaises(ValueError):
            month_workflow.release_and_pay(Payroll.objects.get(employee=self.d), "Meena")
        self.assertNotEqual(Payroll.objects.get(employee=self.d).payment_status, Payroll.PAYMENT_PAID)
        self.assertEqual(len(self.act("done", self.d).json()["done"]), 1)

    def test_done_twice_writes_once(self):
        entry = self.through_done(self.a)
        again = self.act("done", self.a).json()
        self.assertEqual(again["done"], [])
        self.assertEqual(Payroll.objects.filter(employee=self.a).count(), 1)
        self.assertEqual(self.entry(self.a).payroll_id, entry.payroll_id)

    def test_the_advance_instalment_is_taken_once_at_done(self):
        adv = Advance.objects.create(
            employee=self.a,
            advance_type="general",
            amount=Decimal("3000"),
            status="approved",
            total_repaid=Decimal("0"),
            outstanding=Decimal("3000"),
        )
        rep = AdvanceRepayment.objects.create(advance=adv, month=MONTH, year=YEAR, amount=Decimal("1000"))
        self.moved(self.a)
        self.act("generate", self.a)
        rep.refresh_from_db()
        self.assertFalse(rep.is_processed)  # generating saves nothing
        self.assertEqual(Decimal(self.entry(self.a).figures["slip"]["advance_deduction"]), Decimal("1000.00"))
        self.act("clear", self.a)
        self.act("done", self.a)
        rep.refresh_from_db()
        adv.refresh_from_db()
        self.assertTrue(rep.is_processed)
        self.assertEqual(adv.outstanding, Decimal("2000"))

    def test_done_and_paid_need_a_login_for_all_units(self):
        role = Role.objects.create(name="Unit payroll", permissions={"payroll": "edit"})
        unit_hr = HRUser.objects.create(username="mp_unit", password_hash="x", role=role, branch=self.unit)
        auth = _token(unit_hr)
        self.moved(self.c, self.a)
        # a unit login only sees its own unit
        self.assertEqual(set(self.rows(auth=auth)), {"MPC"})
        self.assertEqual(self.act("generate", self.c, auth=auth).status_code, 200)
        self.act("clear", self.c, auth=auth)
        self.assertEqual(self.act("done", self.c, auth=auth).status_code, 403)
        self.assertEqual(self.act("paid", self.c, auth=auth).status_code, 403)


class MainPagesLeaveItAloneTests(_Base):
    def test_the_staff_engine_never_works_it_out_again(self):
        self.through_done(self.a)
        with self.assertRaises(PayrollSkip) as caught:
            with transaction.atomic():
                _generate_staff_payroll(self.a, MONTH, YEAR, allow_locked=True)
        self.assertEqual(str(caught.exception), MISSED_PAYROLL_OWNS)

    def test_payroll_details_cannot_change_it(self):
        p = Payroll.objects.get(pk=self.through_done(self.a).payroll_id)
        r = self.client.patch(
            f"/api/payroll/{p.id}", {"status": "pending"}, content_type="application/json", **self.auth
        )
        self.assertEqual(r.status_code, 409)
        self.assertIn("Missed Payroll", r.json()["error"])

    def test_the_months_mark_as_paid_leaves_it_to_this_page(self):
        p = Payroll.objects.get(pk=self.through_done(self.a).payroll_id)
        _close, ids = month_workflow.mark_paid(MONTH, YEAR, "Meena")
        self.assertNotIn(p.id, ids)
        self.assertIn(Payroll.objects.get(employee=self.e).id, ids)
        p.refresh_from_db()
        self.assertEqual(p.payment_status, "not_paid")
        self.assertEqual(month_workflow.payroll_flags(p)["source"], "missed_payroll")

    def test_the_statement_says_missed_payroll(self):
        p = Payroll.objects.get(pk=self.through_done(self.a).payroll_id)
        self.assertEqual(_workflow_remarks(p, ""), "MISSED PAYROLL")


class PaidTests(_Base):
    def test_paid_marks_the_payment_and_tells_the_employee_once(self):
        entry = self.through_done(self.a)
        r = self.act("paid", self.a, paidOn="2026-11-20")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["notified"], 1)
        p = Payroll.objects.get(pk=entry.payroll_id)
        self.assertEqual(p.payment_status, "paid")
        entry.refresh_from_db()
        self.assertEqual((entry.status, entry.paid_on), ("paid", date(2026, 11, 20)))
        self.assertEqual(Notification.objects.filter(employee=self.a, type="salary_slip").count(), 1)
        again = self.act("paid", self.a).json()
        self.assertEqual(again["done"], [])
        self.assertEqual(Notification.objects.filter(employee=self.a, type="salary_slip").count(), 1)
        # a paid salary is never removed, generated or finalized again
        self.assertEqual(self.act("discard", self.a).json()["done"], [])
        self.assertEqual(self.act("generate", self.a).json()["generated"], [])

    def test_paid_needs_finalize_and_a_real_day(self):
        self.moved(self.a)
        self.act("generate", self.a)
        self.assertIn("finalized", self.act("paid", self.a).json()["refused"][0]["reason"])
        self.assertEqual(self.act("paid", self.a, paidOn="2999-01-01").status_code, 400)


def _sheet_codes(content: bytes, first_row: int, column: int) -> list[str]:
    """The employee codes of a downloaded workbook's data rows (the bank file: row 3 on, column C; the Missed Payroll
    statement: row 5 on, column A)."""
    from openpyxl import load_workbook

    ws = load_workbook(io.BytesIO(content)).active
    out = []
    for (value,) in ws.iter_rows(min_row=first_row, min_col=column, max_col=column, values_only=True):
        if value:
            out.append(str(value))
    return out


class FilesTests(_Base):
    def ids(self, *emps):
        return ",".join(str(e.id) for e in emps)

    def test_statements_of_the_selected_and_no_bank_file_without_a_batch(self):
        self.moved(self.a, self.d)
        self.act("generate", self.a, self.d)
        params = {"kind": "staff", "month": MONTH, "year": YEAR, "ids": self.ids(self.a, self.d)}
        pdf = self.get("download/statement", **params)
        self.assertEqual((pdf.status_code, pdf["Content-Type"]), (200, "application/pdf"))
        xlsx = self.get("download/statement", fmt="xlsx", **params)
        self.assertEqual(xlsx.status_code, 200)
        report = self.get("download/report", **params)
        self.assertEqual(report.status_code, 200)
        self.assertEqual(_sheet_codes(report.content, 5, 1), ["MPA", "MPD"])
        # the bank file and its check are made per payment batch only
        for path in ("bank-check", "download/bank-file"):
            r = self.get(path, **params)
            self.assertEqual(r.status_code, 400, path)
            self.assertIn("per payment batch", r.json()["error"])

    def test_a_stage_export_holds_only_that_stage(self):
        self.moved(self.a, self.c, self.d)
        self.act("generate", self.a, self.c, self.d)
        self.act("clear", self.d)
        params = {"kind": "staff", "month": MONTH, "year": YEAR, "ids": self.ids(self.a, self.c, self.d)}
        generated = self.get("download/report", stage="generated", **params)
        self.assertEqual(_sheet_codes(generated.content, 5, 1), ["MPA", "MPC"])
        confirmed = self.get("download/report", stage="confirmed", **params)
        self.assertEqual(_sheet_codes(confirmed.content, 5, 1), ["MPD"])
        self.assertEqual(self.get("download/statement", stage="confirmed", fmt="xlsx", **params).status_code, 200)
        # nobody is finalized yet, and Pending has no figures
        self.assertEqual(self.get("download/report", stage="finalized", **params).status_code, 400)
        self.assertEqual(self.get("download/report", stage="pending", **params).status_code, 400)
        self.assertEqual(self.get("download/report", stage="later", **params).status_code, 400)

    def test_someone_only_moved_has_no_figures_to_download(self):
        self.moved(self.a, self.c)
        self.act("generate", self.a)
        only_moved = {"kind": "staff", "month": MONTH, "year": YEAR, "ids": self.ids(self.c)}
        self.assertEqual(self.get("download/report", **only_moved).status_code, 400)
        self.assertEqual(self.get("download/statement", **only_moved).status_code, 400)
        both = {**only_moved, "ids": self.ids(self.a, self.c)}
        self.assertEqual(self.get("download/report", **both).status_code, 200)
        self.assertEqual(self.get("entry", id=self.entry(self.c).id).status_code, 409)

    def test_one_entrys_figures(self):
        self.moved(self.a)
        self.act("generate", self.a)
        body = self.get("entry", id=self.entry(self.a).id).json()
        self.assertEqual(body["employee"]["code"], "MPA")
        self.assertTrue(body["earnings"])
        self.assertEqual(body["statement"]["status"], "GENERATED")
        self.assertEqual(body["statement"]["category"], "SKIPPED")
        self.assertEqual(body["entry"]["movedFrom"], "skipped")


class BatchTests(_Base):
    """Payment batches (owner 2026-12-03): one per Mark as Paid, never anyone twice, the bank file per batch."""

    def pay(self, *emps, **extra):
        r = self.act("paid", *emps, **extra)
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()

    def test_paid_makes_exactly_one_batch_of_the_ones_it_paid(self):
        a, d = self.through_done(self.a), self.through_done(self.d)
        self.moved(self.c)
        out = self.pay(self.a, self.d, self.c, paidOn="2026-11-20")
        self.assertEqual(len(out["done"]), 2)
        self.assertIn("finalized", out["refused"][0]["reason"])  # C is not finalized: refused, not batched
        batch = MissedPayrollBatch.objects.get()
        self.assertEqual(out["batch"]["code"], "MPB-S-2026-02-001")
        self.assertEqual(out["batch"]["id"], batch.id)
        self.assertEqual(
            (batch.code, batch.employee_count, batch.total_net, batch.paid_on, batch.created_by),
            ("MPB-S-2026-02-001", 2, a.net + d.net, date(2026, 11, 20), "mp_admin"),
        )
        self.assertEqual(set(batch.entries.values_list("employee_id", flat=True)), {self.a.id, self.d.id})
        self.assertEqual({r["batchCode"] for r in out["done"]}, {"MPB-S-2026-02-001"})
        self.assertEqual(self.rows()["MPA"]["entry"]["batchCode"], "MPB-S-2026-02-001")

    def test_a_later_payment_makes_a_new_batch_without_the_earlier_ones(self):
        self.through_done(self.a)
        first = self.pay(self.a)["batch"]
        self.through_done(self.d)
        out = self.pay(self.a, self.d)
        self.assertEqual([r["employeeCode"] for r in out["done"]], ["MPD"])
        self.assertEqual(out["refused"][0]["employeeCode"], "MPA")  # paid already: never in a second batch
        self.assertEqual(out["batch"]["code"], "MPB-S-2026-02-002")
        self.assertEqual(
            list(MissedPayrollBatch.objects.get(pk=first["id"]).entries.values_list("employee_id", flat=True)),
            [self.a.id],
        )
        self.assertEqual(MissedPayrollBatch.objects.get(pk=out["batch"]["id"]).employee_count, 1)

    def test_a_double_payment_never_pays_or_batches_twice(self):
        self.through_done(self.a)
        stale = list(MissedPayroll.objects.select_related("employee").filter(employee=self.a))
        paid, refused, _notify, batch = service.mark_paid("staff", MONTH, YEAR, stale, date(2026, 11, 20), "Meena")
        self.assertEqual((len(paid), refused, batch.code), (1, [], "MPB-S-2026-02-001"))
        # the same click again with what the first request read (status Done): refused, no second batch
        paid, refused, _notify, batch = service.mark_paid("staff", MONTH, YEAR, stale, date(2026, 11, 20), "Meena")
        self.assertEqual((paid, batch), ([], None))
        self.assertIn("Changed by someone else", refused[0]["reason"])
        again = self.pay(self.a)
        self.assertEqual((again["done"], again["batch"]), ([], None))
        self.assertEqual(MissedPayrollBatch.objects.count(), 1)
        self.assertEqual(MissedPayroll.objects.get(employee=self.a).batch.code, "MPB-S-2026-02-001")

    def test_the_bank_file_of_a_batch_holds_exactly_its_entries_and_downloading_again_adds_history_only(self):
        self.through_done(self.a)
        first = self.pay(self.a)["batch"]
        self.through_done(self.d)
        second = self.pay(self.d)["batch"]
        check = self.get("bank-check", batch=first["id"]).json()
        self.assertEqual([r["code"] for r in check["included"]], ["MPA"])
        self.assertEqual(check["batch"]["code"], "MPB-S-2026-02-001")
        bank = self.get("download/bank-file", batch=first["id"])
        self.assertEqual(bank.status_code, 200)
        self.assertIn("MPB-S-2026-02-001-Bank-File.xlsx", bank["Content-Disposition"])
        self.assertEqual(_sheet_codes(bank.content, 3, 3), ["MPA"])
        self.assertEqual(_sheet_codes(self.get("download/bank-file", batch=second["id"]).content, 3, 3), ["MPD"])
        # again: the same file, one more history row, nothing else changes
        again = self.get("download/bank-file", batch=first["id"])
        self.assertEqual(_sheet_codes(again.content, 3, 3), ["MPA"])
        self.assertEqual(MissedPayrollBatch.objects.count(), 2)
        self.assertEqual(MissedPayrollBankExport.objects.filter(batch_id=first["id"]).count(), 2)
        detail = self.get("batch", id=first["id"]).json()
        self.assertEqual([e["code"] for e in detail["entries"]], ["MPA"])
        self.assertEqual(len(detail["exports"]), 2)
        self.assertEqual(detail["exports"][0]["rows"], 1)
        self.assertEqual(detail["exports"][0]["exportedBy"], "mp_admin")
        listed = self.get("batches", kind="staff", month=MONTH, year=YEAR).json()["batches"]
        self.assertEqual([b["code"] for b in listed], ["MPB-S-2026-02-002", "MPB-S-2026-02-001"])
        self.assertEqual([b["bankExports"] for b in listed], [1, 2])

    def test_the_statements_of_a_batch(self):
        self.through_done(self.a)
        self.through_done(self.d)
        batch = self.pay(self.a, self.d)["batch"]
        report = self.get("download/report", batch=batch["id"])
        self.assertEqual(_sheet_codes(report.content, 5, 1), ["MPA", "MPD"])
        self.assertIn("MPB-S-2026-02-001", report["Content-Disposition"])
        pdf = self.get("download/statement", batch=batch["id"])
        self.assertEqual((pdf.status_code, pdf["Content-Type"]), (200, "application/pdf"))
        self.assertEqual(self.get("download/statement", batch=batch["id"], fmt="xlsx").status_code, 200)
        self.assertEqual(self.get("batch", id=999999).status_code, 400)

    def test_a_unit_login_sees_only_batches_with_its_people(self):
        role = Role.objects.create(name="Unit payroll", permissions={"payroll": "edit"})
        unit_hr = HRUser.objects.create(username="mp_unit2", password_hash="x", role=role, branch=self.unit)
        self.through_done(self.a)
        batch = self.pay(self.a)["batch"]
        auth = _token(unit_hr)
        self.assertEqual(self.get("batches", auth=auth, kind="staff", month=MONTH, year=YEAR).json()["batches"], [])
        self.assertEqual(self.get("batch", auth=auth, id=batch["id"]).status_code, 400)


class BatchBackfillTests(_Base):
    """Migration 0213: the entries paid before batches existed are put in batches, grouped by payment."""

    def test_the_old_paid_entries_are_grouped_by_payment(self):
        from django.apps import apps as django_apps

        backfill = importlib.import_module("api.migrations.0213_missed_payroll_batches").backfill
        for emp in (self.a, self.d, self.c):
            self.through_done(emp)
        t1 = timezone.now().replace(second=5, microsecond=0) - timedelta(days=2)
        t2 = t1 + timedelta(hours=3)
        MissedPayroll.objects.filter(employee__in=[self.a, self.d]).update(
            status="paid", paid_at=t1, paid_by="Meena", paid_on=date(2026, 11, 20)
        )
        MissedPayroll.objects.filter(employee=self.d).update(paid_at=t1 + timedelta(seconds=40))  # the same minute
        MissedPayroll.objects.filter(employee=self.c).update(status="paid", paid_at=t2, paid_by="Meena")
        backfill(django_apps, None)
        batches = list(MissedPayrollBatch.objects.order_by("seq"))
        self.assertEqual([b.code for b in batches], ["MPB-S-2026-02-001", "MPB-S-2026-02-002"])
        self.assertEqual(set(batches[0].entries.values_list("employee_id", flat=True)), {self.a.id, self.d.id})
        self.assertEqual(list(batches[1].entries.values_list("employee_id", flat=True)), [self.c.id])
        self.assertEqual(
            (batches[0].employee_count, batches[0].paid_on, batches[0].created_at), (2, date(2026, 11, 20), t1)
        )
        self.assertEqual(
            batches[0].total_net, sum(MissedPayroll.objects.filter(batch=batches[0]).values_list("net", flat=True))
        )
        # run again: nothing new (only entries without a batch are batched)
        backfill(django_apps, None)
        self.assertEqual(MissedPayrollBatch.objects.count(), 2)


class ProductionTests(_Base):
    def setUp(self):
        super().setUp()
        self.p = _production(code="MPP", branch=self.unit, bank_account="5555", bank_ifsc="ICIC0000001")
        self.q = _production(code="MPQ", per_shift="0", branch=self.unit)
        self.r = _production(code="MPR", branch=self.unit)
        for emp in (self.p, self.q, self.r):
            for d in WORKING_DAYS[:8]:
                _day(emp, d)
        # R: the Production Payroll already paid (a draft) the first half of the month
        first, last = engine.month_bounds(MONTH, YEAR)
        Payroll.objects.create(
            employee=self.r,
            salary_mode=Payroll.SALARY_MODE_SHIFT,
            month=MONTH,
            year=YEAR,
            period_start=first,
            period_end=date(YEAR, MONTH, 14),
            pay_cycle="biweekly",
            base_salary=Decimal("0"),
            gross_salary=Decimal("0"),
            final_salary=Decimal("0"),
        )
        self.last = last

    def test_the_list_and_the_days_no_payroll_pays(self):
        rows = self.rows("production")
        self.assertEqual(rows["MPP"]["category"], "not_generated")
        self.assertEqual(rows["MPQ"]["category"], "no_salary")
        self.assertEqual(rows["MPP"]["payDays"]["days"], self.last.day)
        self.assertEqual(rows["MPR"]["payDays"]["ranges"][0][0], date(YEAR, MONTH, 15).isoformat())
        # staff employees are never on the production tab, and production has no move
        self.assertNotIn("MPA", rows)

    def test_done_adds_one_row_for_the_month_and_it_is_final(self):
        entry = self.through_done(self.p, kind="production")
        p = Payroll.objects.get(pk=entry.payroll_id)
        self.assertEqual((p.period_start, p.period_end), engine.month_bounds(MONTH, YEAR))
        self.assertEqual(p.source, "missed_payroll")
        self.assertEqual(p.gross_salary, Decimal("4000.00"))  # 8 shifts x 500
        spans = coverage.spans_for_employee(self.p.id)
        self.assertTrue(spans and all(s.row.final for s in spans))
        # nothing of the month is left to pay now
        self.assertNotIn("MPP", {c for c, r in self.rows("production").items() if r["entry"] is None})

    def test_a_production_payment_batch(self):
        self.through_done(self.p, kind="production")
        out = self.act("paid", self.p, kind="production").json()
        self.assertEqual(out["batch"]["code"], "MPB-P-2026-02-001")
        self.assertEqual(out["notified"], 0)
        bank = self.get("download/bank-file", batch=out["batch"]["id"])
        self.assertEqual(_sheet_codes(bank.content, 3, 3), ["MPP"])

    def test_production_keeps_its_own_words_and_remove(self):
        self.act("generate", self.p, kind="production")
        self.act("clear", self.p, kind="production")
        out = self.act("discard", self.p, kind="production").json()
        self.assertIn("Only a generated (not cleared) payroll can be removed.", out["refused"][0]["reason"])
        self.act("unclear", self.p, kind="production")
        self.assertIn("Clear it first", self.act("done", self.p, kind="production").json()["refused"][0]["reason"])
        self.assertEqual(len(self.act("discard", self.p, kind="production").json()["done"]), 1)

    def test_a_worker_paid_by_a_draft_for_their_worked_days_is_not_missed(self):
        # R worked only in the first half, which the draft pays: only listed to check (the draft is not Cleared)
        self.assertEqual(self.rows("production")["MPR"]["category"], "not_cleared")

    def test_only_the_days_no_payroll_pays_are_paid(self):
        later = [d for d in WORKING_DAYS if d.day >= 16][:3]
        for d in later:
            _day(self.r, d)
        self.assertEqual(self.rows("production")["MPR"]["category"], "not_generated")
        self.assertEqual(self.act("generate", self.r, kind="production").json()["skipped"], [])
        entry = self.entry(self.r, kind="production")
        self.assertEqual(entry.figures["payRanges"], [[date(YEAR, MONTH, 15).isoformat(), self.last.isoformat()]])
        # the first half is the draft's: only the three days worked after it are paid here
        self.assertEqual(entry.gross, Decimal("1500.00"))
