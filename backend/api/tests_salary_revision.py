"""Promotion & Increment (owner 2026-12-04): the salary is locked after creation, every change is a request decided by its
approver through a secure single-use link (staff: the Department Head; production: the Factory Manager), and an approved
change counts from the pay period holding its effective date.

Run via: DATABASE_URL= DB_TEST_NAME=test_uktex_inc python manage.py test api.tests_salary_revision --keepdb --noinput
"""

import json
from datetime import date, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest import mock

from django.test import TestCase
from django.utils import timezone

from .clock import ist_today
from .employee_bulk_views import _apply_row_updates
from .jwt_utils import sign_token
from .models import (
    AuditLog,
    Branch,
    Department,
    DepartmentManager,
    Designation,
    Employee,
    HRUser,
    ManagerDepartmentAssignment,
    PayrollMonthClose,
    ProductionPeriodClose,
    Promotion,
    Role,
    SalaryApprovalLink,
    SalaryIncrement,
    SalaryRevision,
    SalaryRevisionSettings,
)
from .salary_revision import history, lock, production_split, service

R = SalaryRevision
STAFF_SPLIT = {
    "basic": "9000.00",
    "da": "3000.00",
    "retainingAllowance": "3000.00",
    "otherAllowance": "6000.00",
    "petrolAllowance": "3000.00",
    "hra": "3000.00",
    "specialAllowance": "1500.00",
    "ca": "1500.00",
}


def _bearer(user: HRUser) -> dict:
    return {"HTTP_AUTHORIZATION": f"Bearer {sign_token({'role': 'hr', 'hrUserId': user.id})}"}


def _first_of_month(day: date) -> date:
    return day.replace(day=1)


def _next_month_start(day: date) -> date:
    return (day.replace(day=28) + timedelta(days=4)).replace(day=1)


class Base(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = HRUser.objects.create(username="inc_admin", password_hash="x", is_super_admin=True)
        cls.branch = Branch.objects.create(name="Inc HQ", code="IHQ")
        cls.staff_dept = Department.objects.create(name="Inc Accounts", branch=cls.branch, category="staff")
        cls.prod_dept = Department.objects.create(name="Inc Stitching", branch=cls.branch, category="production")
        cls.clerk = Designation.objects.create(title="Inc Clerk", department=cls.staff_dept, category="staff")
        cls.senior = Designation.objects.create(title="Inc Senior Clerk", department=cls.staff_dept, category="staff")
        cls.tailor = Designation.objects.create(title="Inc Tailor", department=cls.prod_dept, category="production")
        cls.boss = cls._emp("INC900", "Boss", email="boss@example.com", phone="9000000001")
        cls.head = DepartmentManager.objects.create(employee=cls.boss)
        ManagerDepartmentAssignment.objects.create(manager=cls.head, department=cls.staff_dept)
        cls.asha = cls._emp("INC001", "Asha", salary="30000.00")
        cls.fm = cls._emp("INC800", "Factory", email="fm@example.com", phone="9000000002", dept=cls.prod_dept)
        cls.mani = cls._emp("INC101", "Mani", rate="600.00", kind="production", dept=cls.prod_dept, desig=cls.tailor)
        row = SalaryRevisionSettings.get()
        row.factory_manager = cls.fm
        row.save()

    @classmethod
    def _emp(cls, code, first, *, salary=None, rate=None, kind="staff", dept=None, desig=None, email=None, phone=None):
        from . import salary_split

        emp = Employee.objects.create(
            employee_code=code,
            first_name=first,
            last_name="Inc",
            employment_type=kind,
            status="active",
            branch=cls.branch,
            department=dept or cls.staff_dept,
            designation=desig or (cls.clerk if kind == "staff" else cls.tailor),
            salary_type="monthly",
            salary_amount=Decimal(salary) if salary else None,
            salary_per_shift=Decimal(rate) if rate else None,
            production_pay_cycle="weekly" if kind == "production" else None,
            email=email,
            phone=phone,
            join_date="2025-01-01",
        )
        if salary:
            parts, _ = salary_split.parse_breakup(STAFF_SPLIT)
            salary_split.apply_to_employee(emp, parts)
            emp.save()
        return emp

    def setUp(self):
        self.sent = []
        self.whatsapp = []

        def fake_email(type_key, to_email=None, params=None, **kw):
            self.sent.append({"type": type_key, "to": to_email, "params": params, **kw})
            return SimpleNamespace(status="sent", error_message="", pk=len(self.sent))

        def fake_whatsapp(employee, type_key, params, **kw):
            self.whatsapp.append({"employee": employee, "type": type_key, "params": params, **kw})
            return SimpleNamespace(status="queued", error_message="", pk=len(self.whatsapp))

        for target, fake in (
            ("api.email_service.send_email", fake_email),
            ("api.whatsapp_service.send_notification", fake_whatsapp),
        ):
            patcher = mock.patch(target, side_effect=fake)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.today = ist_today()

    # ── helpers ──

    def call(self, method, url, body=None, user=None, auth=True):
        headers = _bearer(user or self.admin) if auth else {}
        fn = getattr(self.client, method)
        if body is None:
            return fn(url, **headers)
        return fn(url, data=json.dumps(body), content_type="application/json", **headers)

    def raise_request(self, kind="staff", emp=None, submit=True, **body):
        emp = emp or (self.asha if kind == "staff" else self.mani)
        data = {
            "employeeId": emp.pk,
            "type": "increment",
            "newAmount": 33000 if kind == "staff" else 650,
            "effectiveDate": _first_of_month(self.today).isoformat(),
            "reason": "Annual review",
            "submit": submit,
            **body,
        }
        return self.call("post", f"/api/increments/{kind}/requests", data)

    def last_token(self) -> str:
        return self.sent[-1]["params"]["approval_link"].rsplit("/", 1)[1]

    def decide(self, token, decision="approve", note=""):
        return self.call(
            "post", f"/api/salary-approval/{token}/decide", {"decision": decision, "note": note}, auth=False
        )


# ─────────────────────────────── the lock ───────────────────────────────


class LockedSalaryTests(Base):
    def test_edit_employee_refuses_a_new_salary_but_takes_the_same_one_back(self):
        r = self.call("patch", f"/api/employees/{self.asha.pk}", {"salaryAmount": 35000})
        self.assertEqual(r.status_code, 409, r.content)
        self.assertEqual(r.json()["code"], "salary_locked")
        self.assertEqual(r.json()["field"], "salaryAmount")
        self.asha.refresh_from_db()
        self.assertEqual(self.asha.salary_amount, Decimal("30000.00"))
        same = self.call("patch", f"/api/employees/{self.asha.pk}", {"salaryAmount": 30000, "lastName": "Renamed"})
        self.assertEqual(same.status_code, 200, same.content)

    def test_edit_employee_refuses_a_changed_split_and_a_cleared_salary(self):
        split = {**STAFF_SPLIT, "basic": "8000.00", "da": "4000.00"}
        r = self.call("patch", f"/api/employees/{self.asha.pk}", {"salaryBreakup": split})
        self.assertEqual((r.status_code, r.json()["field"]), (409, "salaryBreakup"))
        cleared = self.call("patch", f"/api/employees/{self.asha.pk}", {"salaryAmount": None})
        self.assertEqual(cleared.status_code, 409)
        same_split = self.call("patch", f"/api/employees/{self.asha.pk}", {"salaryBreakup": STAFF_SPLIT})
        self.assertEqual(same_split.status_code, 200, same_split.content)

    def test_production_rate_and_its_split_are_locked(self):
        r = self.call("patch", f"/api/employees/{self.mani.pk}", {"salaryPerShift": 700})
        self.assertEqual((r.status_code, r.json()["field"]), (409, "salaryPerShift"))
        r = self.call(
            "patch", f"/api/employees/{self.mani.pk}", {"productionSplit": {"shiftSalary": 500, "others": 100}}
        )
        self.assertEqual((r.status_code, r.json()["field"]), (409, "productionSplit"))
        # the split shown today may come back unchanged (the forms send the whole employee)
        same = self.call(
            "patch", f"/api/employees/{self.mani.pk}", {"productionSplit": {"shiftSalary": 600, "others": 0}}
        )
        self.assertEqual(same.status_code, 200, same.content)

    def test_an_empty_salary_may_be_filled_once(self):
        empty = self._emp("INC002", "Empty")
        r = self.call("patch", f"/api/employees/{empty.pk}", {"salaryAmount": 18000})
        self.assertEqual(r.status_code, 200, r.content)
        again = self.call("patch", f"/api/employees/{empty.pk}", {"salaryAmount": 19000})
        self.assertEqual(again.status_code, 409)

    def test_the_employee_profile_salary_section_is_locked(self):
        r = self.call("patch", f"/api/employees/{self.asha.pk}/profile/salary", {"salaryAmount": 40000})
        self.assertEqual(r.status_code, 409, r.content)
        self.assertEqual(r.json()["code"], "salary_locked")

    def test_bulk_upload_fails_the_row_of_an_existing_salary_but_fills_an_empty_one(self):
        changed, _warnings, error = _apply_row_updates(self.asha, {"Salary Amount": 31000}, None)
        self.assertEqual(changed, [])
        self.assertIn("Promotion & Increment", error)
        changed, _w, error = _apply_row_updates(self.mani, {"Salary Per Shift": 650}, None)
        self.assertIn("Salary Per Shift cannot be changed", error)
        _c, _w, error = _apply_row_updates(self.mani, {"Per-Day Shift Salary": 500, "Others": 150}, None)
        self.assertIn("Overall Shift Salary cannot be changed", error)
        # the same overall in a different split is a change of the split: locked as well
        _c, _w, error = _apply_row_updates(self.mani, {"Per-Day Shift Salary": 500, "Others": 100}, None)
        self.assertIn("Per-Day Shift Salary / Others split cannot be changed", error)
        # the figures shown today come back unchanged: not a change
        changed, _w, error = _apply_row_updates(self.mani, {"Per-Day Shift Salary": 600, "Others": 0}, None)
        self.assertIsNone(error)
        self.assertEqual(changed, [])
        split = {"Basic": 8000, "DA": 4000, "Retaining Allowance": 3000}
        _c, _w, error = _apply_row_updates(self.asha, {"Salary Amount": 30000, **split}, None)
        self.assertIsNotNone(error)
        empty = self._emp("INC003", "Blank")
        changed, _w, error = _apply_row_updates(empty, {"Salary Amount": 21000}, None)
        self.assertIsNone(error)
        self.assertIn("Salary Amount", changed)

    def test_factory_set_payroll_refuses_a_different_salary(self):
        Employee.objects.filter(pk=self.asha.pk).update(is_factory=True)
        r = self.call(
            "post",
            "/api/employees/factory/payroll",
            {"employeeIds": [self.asha.pk], "category": "staff", "salaryAmount": 45000},
        )
        self.assertEqual(r.status_code, 400, r.content)
        self.assertIn("Promotion & Increment", r.json()["error"])
        self.asha.refresh_from_db()
        self.assertEqual(self.asha.salary_amount, Decimal("30000.00"))

    def test_the_old_increment_endpoint_is_retired(self):
        r = self.call("post", "/api/increments", {"employeeId": self.asha.pk, "percent": 10})
        self.assertEqual((r.status_code, r.json()["code"]), (409, "salary_locked"))
        self.asha.refresh_from_db()
        self.assertEqual(self.asha.salary_amount, Decimal("30000.00"))

    def test_a_new_employee_still_gets_a_salary_and_a_production_split(self):
        r = self.call(
            "post",
            "/api/employees",
            {
                "employeeCode": "INC150",
                "phone": "9000000150",
                "firstName": "New",
                "lastName": "Tailor",
                "employmentType": "production",
                "branchId": self.branch.pk,
                "departmentId": self.prod_dept.pk,
                "designationId": self.tailor.pk,
                "salaryPerShift": 700,
                "productionSplit": {"shiftSalary": 600, "others": 100},
            },
        )
        self.assertEqual(r.status_code, 201, r.content)
        emp = Employee.objects.get(employee_code="INC150")
        self.assertEqual(emp.salary_per_shift, Decimal("700.00"))
        self.assertEqual(emp.production_split, {"shiftSalary": 600.0, "others": 100.0})
        self.assertEqual(
            r.json()["productionSplit"], {"shiftSalary": 600.0, "others": 100.0, "overall": 700.0, "recorded": True}
        )
        # only the two parts sent: the Overall Shift Salary is their total
        parts_only = self.call(
            "post",
            "/api/employees",
            {
                "employeeCode": "INC152",
                "phone": "9000000152",
                "firstName": "Parts",
                "lastName": "Only",
                "employmentType": "production",
                "branchId": self.branch.pk,
                "departmentId": self.prod_dept.pk,
                "productionSplit": {"shiftSalary": "350", "others": "100"},
            },
        )
        self.assertEqual(parts_only.status_code, 201, parts_only.content)
        self.assertEqual(Employee.objects.get(employee_code="INC152").salary_per_shift, Decimal("450.00"))
        bad = self.call(
            "post",
            "/api/employees",
            {
                "employeeCode": "INC151",
                "phone": "9000000151",
                "firstName": "Bad",
                "lastName": "Split",
                "employmentType": "production",
                "branchId": self.branch.pk,
                "departmentId": self.prod_dept.pk,
                "salaryPerShift": 700,
                "productionSplit": {"shiftSalary": 600, "others": 200},
            },
        )
        self.assertEqual(bad.status_code, 400, bad.content)

    def test_lock_refusal_unit(self):
        self.assertIsNone(lock.refusal(self.asha, {"firstName": "X"}))
        self.assertIsNone(lock.refusal(self.asha, {"salaryAmount": "30000.00"}))
        self.assertEqual(lock.refusal(self.asha, {"salaryAmount": "30000.01"})[1], "salaryAmount")

    def test_the_salary_type_is_locked_everywhere(self):
        # owner 2026-12-04: the salary type (Monthly / Weekly) is fixed when the employee is created
        start = self.asha.salary_type
        other = "weekly" if start == "monthly" else "monthly"
        r = self.call("patch", f"/api/employees/{self.asha.pk}", {"salaryType": other})
        self.assertEqual((r.status_code, r.json()["code"], r.json()["field"]), (409, "salary_locked", "salaryType"))
        self.assertIn("fixed when the employee is created", r.json()["error"])
        r = self.call("patch", f"/api/employees/{self.asha.pk}/profile/salary", {"salaryType": other})
        self.assertEqual((r.status_code, r.json()["code"]), (409, "salary_locked"))
        cleared = self.call("patch", f"/api/employees/{self.asha.pk}", {"salaryType": ""})
        self.assertEqual(cleared.status_code, 409)
        same = self.call("patch", f"/api/employees/{self.asha.pk}", {"salaryType": start, "lastName": "Kept"})
        self.assertEqual(same.status_code, 200, same.content)
        _changed, _w, error = _apply_row_updates(self.asha, {"Salary Type": other.title()}, None)
        self.assertEqual(error, lock.TYPE_MESSAGE)
        _changed, _w, error = _apply_row_updates(self.asha, {"Salary Type": start.title()}, None)
        self.assertIsNone(error)
        self.asha.refresh_from_db()
        self.assertEqual(self.asha.salary_type, start)


# ─────────────────────────────── production split ───────────────────────────────


class ProductionSplitTests(TestCase):
    """The production salary structure (owner 2026-12-05): Overall Shift Salary = Per-Day Shift Salary + Others."""

    S, O = production_split.SHIFT, production_split.OTHERS_KEY

    def test_validate_and_resolve(self):
        D, S, O = Decimal, self.S, self.O
        self.assertEqual(production_split.default_split(D("600")), {S: D("600.00"), O: D("0.00")})
        self.assertIsNone(production_split.validate(D("600"), production_split.default_split(D("600"))))
        parts, error = production_split.parse({"shiftSalary": 350, "others": 100})
        self.assertIsNone(error)
        self.assertIsNone(production_split.validate(D("450"), parts))
        self.assertIsNotNone(production_split.validate(D("460"), parts))  # does not add up
        self.assertEqual(production_split.parse({"shiftSalary": 450})[0], {S: D("450.00"), O: D("0.00")})  # Others 0
        self.assertIsNotNone(production_split.parse({"others": 100})[1])  # the shift salary is required
        self.assertIsNotNone(production_split.parse({"shiftSalary": 500, "others": -50})[1])
        self.assertIsNotNone(production_split.parse({"shiftSalary": "350.005"})[1])  # two decimals at most
        self.assertIsNotNone(production_split.validate(D("100"), {S: D("0"), O: D("100")}))  # shift salary > 0
        # a new rate keeps the stored Others, the shift salary takes the rest
        resolved, error = production_split.resolve(D("500"), None, parts)
        self.assertIsNone(error)
        self.assertEqual(resolved, {S: D("400.00"), O: D("100.00")})
        # no stored split: everything is the shift salary
        self.assertEqual(production_split.resolve(D("650"), None, None)[0], {S: D("650.00"), O: D("0.00")})
        # Others as large as the new rate: refused
        self.assertIsNotNone(production_split.resolve(D("90"), None, parts)[1])

    def test_an_older_eight_part_record_is_read_as_shift_salary_and_others(self):
        D, S, O = Decimal, self.S, self.O
        parts = production_split.from_json({"basic": 600, "da": 30, "hra": 20, "ca": 0})
        self.assertEqual(parts, {S: D("600.00"), O: D("50.00")})
        self.assertEqual(production_split.to_json(parts), {"shiftSalary": 600.0, "others": 50.0})

    def test_the_cells_of_a_form_or_sheet(self):
        D, S, O = Decimal, self.S, self.O
        cells = production_split.from_cells
        self.assertEqual(cells(None, "", None), (None, None, None))
        self.assertEqual(cells(350, 100, None), (D("450.00"), {S: D("350.00"), O: D("100.00")}, None))
        self.assertEqual(cells(350, None, 350)[0], D("350.00"))  # Others blank = 0
        self.assertEqual(cells(None, None, 500), (D("500.00"), {S: D("500.00"), O: D("0.00")}, None))  # old sheet
        self.assertEqual(cells(None, 100, 500)[1], {S: D("400.00"), O: D("100.00")})
        self.assertIn("is not Per-Day Shift Salary", cells(350, 100, 500)[2])
        self.assertIsNotNone(cells(None, 100, None)[2])  # Others alone is not a salary
        self.assertIsNotNone(cells("abc", 0, None)[2])

    def test_pay_stays_shifts_times_the_overall_rate_and_the_parts_add_up(self):
        D, S, O = Decimal, self.S, self.O
        parts = {S: D("350.00"), O: D("100.00")}
        for shifts, overall in (
            ("0.25", "112.50"),
            ("0.50", "225.00"),
            ("0.75", "337.50"),
            ("1", "450"),
            ("3", "1350"),
        ):
            paid = production_split.amounts_for(D(shifts), parts)
            self.assertEqual(paid["overall"], D(overall))
            self.assertEqual(paid[S] + paid[O], paid["overall"])
        odd = production_split.amounts_for(D("0.25"), {S: D("333.33"), O: D("66.67")})
        self.assertEqual((odd[S], odd[O], odd["overall"]), (D("83.33"), D("16.67"), D("100.00")))
        block = production_split.breakdown_json(D("2"), parts)
        self.assertEqual(
            block,
            {
                "shiftSalary": 350.0,
                "others": 100.0,
                "overall": 450.0,
                "shiftSalaryAmount": 700.0,
                "othersAmount": 200.0,
            },
        )
        # a row worked out before the structure existed: the whole rate and gross were shift salary
        old = {"earnings": {"salaryPerShift": 500.0, "grossSalary": 1750.0}}
        self.assertEqual(
            production_split.of_breakdown(old),
            {"shiftSalary": 500.0, "others": 0.0, "overall": 500.0, "shiftSalaryAmount": 1750.0, "othersAmount": 0.0},
        )
        self.assertEqual(production_split.of_breakdown({"rateSplit": block}), block)

    def test_the_pf_share_is_the_shift_salary_part(self):
        emp = Employee(salary_per_shift=Decimal("450.00"), production_split={"shiftSalary": 350, "others": 100})
        self.assertEqual(production_split.shift_share(emp), Decimal("350.00") / Decimal("450.00"))
        self.assertTrue(production_split.recorded(emp))
        plain = Employee(salary_per_shift=Decimal("450.00"))
        self.assertEqual(production_split.shift_share(plain), Decimal(1))  # nothing recorded: the whole rate
        self.assertFalse(production_split.recorded(plain))
        stale = Employee(salary_per_shift=Decimal("500.00"), production_split={"shiftSalary": 350, "others": 100})
        self.assertEqual(production_split.effective_split(stale)[self.S], Decimal("500.00"))  # no longer adds up


# ─────────────────────────────── the request and its link ───────────────────────────────


class ApprovalFlowTests(Base):
    def test_raise_submit_and_approve_through_the_link(self):
        r = self.raise_request()
        self.assertEqual(r.status_code, 201, r.content)
        body = r.json()
        self.assertEqual(body["status"], "pending")
        self.assertEqual(self.sent[-1]["to"], "boss@example.com")
        self.assertEqual(self.sent[-1]["type"], "salary_approval_request")
        self.assertEqual(self.whatsapp[-1]["employee"].pk, self.boss.pk)
        token = self.last_token()
        self.assertNotIn(token, json.dumps(body))  # HR never sees the token
        rev = R.objects.get(pk=body["id"])
        self.assertEqual((rev.approver_id, rev.approver_role), (self.boss.pk, R.ROLE_HOD))
        self.assertFalse(SalaryApprovalLink.objects.filter(token_hash=token).exists())  # only the hash is stored

        page = self.call("get", f"/api/salary-approval/{token}", auth=False)
        self.assertEqual(page.status_code, 200, page.content)
        self.assertTrue(page.json()["canApprove"])
        self.assertEqual(page["Cache-Control"], "no-store")
        self.assertEqual(SalaryApprovalLink.objects.get(revision=rev).open_count, 1)

        done = self.decide(token)
        self.assertEqual(done.status_code, 200, done.content)
        rev.refresh_from_db()
        self.assertEqual(rev.status, R.STATUS_APPLIED)  # dated this month: applied at once
        self.assertEqual(rev.decided_by, "Boss Inc")
        self.asha.refresh_from_db()
        self.assertEqual(self.asha.salary_amount, Decimal("33000.00"))
        from . import salary_split

        self.assertIsNone(salary_split.validate(self.asha.salary_amount, salary_split.breakup_of(self.asha)))
        ledger = SalaryIncrement.objects.get(employee=self.asha)
        self.assertEqual((ledger.new_salary, ledger.pay_basis), (Decimal("33000.00"), "monthly"))
        self.assertEqual(rev.increment_id, ledger.pk)
        self.assertIn("approved by Boss Inc", ledger.added_by)
        actions = set(AuditLog.objects.filter(module="increment", record_id=rev.pk).values_list("action", flat=True))
        self.assertTrue({"create", "approve", "update"} <= actions, actions)

        # the history list shows who approved it
        history_rows = self.call("get", "/api/increments/history").json()["results"]
        row = next(x for x in history_rows if x["employeeId"] == self.asha.pk)
        self.assertEqual((row["approvedBy"], row["payBasis"], row["revisionId"]), ("Boss Inc", "monthly", rev.pk))

    def test_a_used_link_cannot_decide_again(self):
        self.raise_request()
        token = self.last_token()
        self.assertEqual(self.decide(token).status_code, 200)
        again = self.decide(token, "reject", "changed my mind")
        self.assertEqual((again.status_code, again.json()["code"]), (409, "link_used"))
        # it still opens, showing the decision
        page = self.call("get", f"/api/salary-approval/{token}", auth=False)
        self.assertEqual(page.status_code, 200)
        self.assertFalse(page.json()["canDecide"])

    def test_reject_needs_a_reason_and_changes_nothing(self):
        rev_id = self.raise_request().json()["id"]
        token = self.last_token()
        r = self.decide(token, "reject")
        self.assertEqual((r.status_code, r.json()["code"]), (400, "note_required"))
        r = self.decide(token, "reject", "Budget is frozen")
        self.assertEqual(r.status_code, 200, r.content)
        rev = R.objects.get(pk=rev_id)
        self.assertEqual((rev.status, rev.decision_note), (R.STATUS_REJECTED, "Budget is frozen"))
        self.asha.refresh_from_db()
        self.assertEqual(self.asha.salary_amount, Decimal("30000.00"))
        self.assertFalse(SalaryIncrement.objects.filter(employee=self.asha).exists())

    def test_an_expired_link_is_refused(self):
        rev_id = self.raise_request().json()["id"]
        token = self.last_token()
        SalaryApprovalLink.objects.filter(revision_id=rev_id).update(expires_at=timezone.now() - timedelta(minutes=1))
        r = self.decide(token)
        self.assertEqual((r.status_code, r.json()["code"]), (410, "link_expired"))
        self.assertEqual(self.call("get", f"/api/salary-approval/{token}", auth=False).status_code, 410)
        self.assertEqual(R.objects.get(pk=rev_id).status, R.STATUS_PENDING)

    def test_an_unknown_token_is_404(self):
        self.assertEqual(self.call("get", "/api/salary-approval/" + "x" * 43, auth=False).status_code, 404)

    def test_resend_revokes_the_older_link(self):
        rev_id = self.raise_request().json()["id"]
        old = self.last_token()
        r = self.call("post", f"/api/increments/staff/requests/{rev_id}/resend", {})
        self.assertEqual(r.status_code, 200, r.content)
        new = self.last_token()
        self.assertNotEqual(old, new)
        self.assertEqual(self.decide(old).json()["code"], "link_revoked")
        self.assertEqual(self.decide(new).status_code, 200)

    def test_cancel_closes_the_link(self):
        rev_id = self.raise_request().json()["id"]
        token = self.last_token()
        r = self.call("post", f"/api/increments/staff/requests/{rev_id}/cancel", {})
        self.assertEqual(r.status_code, 400)  # a reason is required
        r = self.call("post", f"/api/increments/staff/requests/{rev_id}/cancel", {"reason": "Raised by mistake"})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(self.decide(token).json()["code"], "link_revoked")

    def test_blocked_without_a_department_head(self):
        self.head.is_active = False
        self.head.save()
        r = self.raise_request()
        self.assertEqual((r.status_code, r.json()["code"]), (409, "no_approver"))
        self.assertFalse(R.objects.filter(employee=self.asha).exists())
        draft = self.raise_request(submit=False)
        self.assertEqual(draft.status_code, 201, draft.content)
        r = self.call("post", f"/api/increments/staff/requests/{draft.json()['id']}/submit", {})
        self.assertEqual((r.status_code, r.json()["code"]), (409, "no_approver"))
        check = self.call("get", f"/api/increments/staff/check?employeeId={self.asha.pk}").json()
        self.assertIsNotNone(check["problem"])

    def test_nobody_approves_their_own_salary(self):
        self.boss.salary_amount = Decimal("50000")
        self.boss.save()
        r = self.raise_request(emp=self.boss, newAmount=55000)
        self.assertEqual((r.status_code, r.json()["code"]), (409, "no_approver"))

    def test_production_goes_to_the_factory_manager_and_is_blocked_without_one(self):
        r = self.raise_request("production")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(self.sent[-1]["to"], "fm@example.com")
        rev = R.objects.get(pk=r.json()["id"])
        self.assertEqual(rev.approver_role, R.ROLE_FACTORY_MANAGER)
        self.assertEqual(self.decide(self.last_token()).status_code, 200)
        self.mani.refresh_from_db()
        self.assertEqual(self.mani.salary_per_shift, Decimal("650.00"))
        self.assertEqual(self.mani.production_split, {"shiftSalary": 650.0, "others": 0.0})
        self.assertEqual(SalaryIncrement.objects.get(employee=self.mani).pay_basis, "per_shift")

        other = self._emp("INC102", "Ravi", rate="500.00", kind="production", dept=self.prod_dept)
        SalaryRevisionSettings.objects.filter(pk=1).update(factory_manager=None)
        r = self.raise_request("production", emp=other, newAmount=550)
        self.assertEqual((r.status_code, r.json()["code"]), (409, "no_approver"))

    def test_a_link_stops_when_the_approver_changes(self):
        self.raise_request()
        token = self.last_token()
        new_boss = self._emp("INC901", "Newboss", email="nb@example.com")
        self.head.is_active = False
        self.head.save()
        new_head = DepartmentManager.objects.create(employee=new_boss)
        ManagerDepartmentAssignment.objects.create(manager=new_head, department=self.staff_dept)
        r = self.decide(token)
        self.assertEqual((r.status_code, r.json()["code"]), (409, "approver_changed"))

    def test_one_open_request_per_employee(self):
        self.assertEqual(self.raise_request().status_code, 201)
        again = self.raise_request(newAmount=34000)
        self.assertEqual((again.status_code, again.json()["code"]), (409, "open_request"))

    def test_an_increment_must_raise_and_a_correction_may_lower(self):
        r = self.raise_request(newAmount=29000)
        self.assertEqual(r.status_code, 400)
        r = self.raise_request(type="correction", newAmount=29000)
        self.assertEqual(r.status_code, 201, r.content)

    def test_promotion_with_salary_writes_both_histories(self):
        r = self.raise_request(type="promotion", newDesignationId=self.senior.pk, newAmount=36000)
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(self.decide(self.last_token()).status_code, 200)
        self.asha.refresh_from_db()
        self.assertEqual((self.asha.designation_id, self.asha.salary_amount), (self.senior.pk, Decimal("36000.00")))
        promo = Promotion.objects.get(employee=self.asha)
        self.assertEqual(promo.new_designation_id, self.senior.pk)
        self.assertEqual(R.objects.get(pk=r.json()["id"]).promotion_id, promo.pk)

    def test_a_promotion_without_a_salary_change_stays_on_the_promotion_page(self):
        r = self.raise_request(type="promotion", newDesignationId=self.senior.pk, newAmount=30000)
        self.assertEqual((r.status_code, r.json()["code"]), (400, "no_salary_change"))
        r = self.call("post", "/api/promotions", {"employeeId": self.asha.pk, "newDesignationId": self.senior.pk})
        self.assertEqual(r.status_code, 201, r.content)

    def test_list_overview_and_settings(self):
        self.raise_request()
        listed = self.call("get", "/api/increments/staff/requests?status=open").json()
        self.assertEqual(listed["total"], 1)
        self.assertEqual(self.call("get", "/api/increments/staff/overview").status_code, 200)
        self.assertEqual(self.call("get", "/api/increments/production/requests").json()["total"], 0)
        settings = self.call("get", "/api/salary-approval-settings")
        self.assertEqual(settings.status_code, 200, settings.content)
        self.fm.status = "inactive"
        self.fm.save()
        r = self.call("put", "/api/salary-approval-settings", {"factoryManagerId": self.fm.pk})
        self.assertEqual(r.status_code, 400, r.content)

    def test_a_view_only_role_cannot_raise(self):
        role = Role.objects.create(name="Inc Viewer", permissions={"increment": "view"})
        viewer = HRUser.objects.create(username="inc_viewer", password_hash="x", role=role)
        self.assertEqual(self.call("get", "/api/increments/staff/requests", user=viewer).status_code, 200)
        r = self.call(
            "post",
            "/api/increments/staff/requests",
            {"employeeId": self.asha.pk, "type": "increment", "newAmount": 33000},
            user=viewer,
        )
        self.assertEqual(r.status_code, 403)

    def test_a_branch_login_sees_only_its_branch(self):
        other_branch = Branch.objects.create(name="Inc Unit", code="IUN")
        role = Role.objects.create(name="Inc Branch", permissions={"increment": "edit"})
        local = HRUser.objects.create(username="inc_local", password_hash="x", role=role, branch=other_branch)
        self.raise_request()
        self.assertEqual(self.call("get", "/api/increments/staff/requests", user=local).json()["total"], 0)
        r = self.call("get", f"/api/increments/staff/check?employeeId={self.asha.pk}", user=local)
        self.assertEqual(r.status_code, 404)


# ─────────────────────────────── effective dates ───────────────────────────────


class EffectiveDateTests(Base):
    def test_a_future_change_waits_for_its_date_but_payroll_already_follows_it(self):
        start = _next_month_start(self.today)
        rev_id = self.raise_request(effectiveDate=start.isoformat()).json()["id"]
        self.assertEqual(self.decide(self.last_token()).status_code, 200)
        rev = R.objects.get(pk=rev_id)
        self.assertEqual(rev.status, R.STATUS_APPROVED)
        self.asha.refresh_from_db()
        self.assertEqual(self.asha.salary_amount, Decimal("30000.00"))  # the profile waits for the date
        self.assertEqual(history.salary_on(self.asha, self.today), Decimal("30000.00"))
        self.assertEqual(history.salary_on(self.asha, start), Decimal("33000.00"))
        self.assertEqual(history.salary_on(self.asha, start + timedelta(days=40)), Decimal("33000.00"))
        # an approved change still counts as the open request (one at a time) and cannot be cancelled
        self.assertEqual(self.raise_request(newAmount=34000).json()["code"], "open_request")
        r = self.call("post", f"/api/increments/staff/requests/{rev_id}/cancel", {"reason": "x"})
        self.assertEqual(r.status_code, 409)
        # the daily job writes it on its date
        self.assertEqual(service.apply_due(start - timedelta(days=1)), 0)
        self.assertEqual(service.apply_due(start), 1)
        self.asha.refresh_from_db()
        self.assertEqual(self.asha.salary_amount, Decimal("33000.00"))
        self.assertEqual(R.objects.get(pk=rev_id).status, R.STATUS_APPLIED)

    def test_a_date_inside_a_finalized_month_is_refused_with_the_reason(self):
        month_start = _first_of_month(self.today)
        PayrollMonthClose.objects.create(month=month_start.month, year=month_start.year, finalized_at=timezone.now())
        r = self.raise_request(effectiveDate=month_start.isoformat())
        self.assertEqual(r.status_code, 400, r.content)
        self.assertEqual(r.json()["field"], "effectiveDate")
        self.assertIn("finalized", r.json()["error"])
        nxt = _next_month_start(self.today)
        self.assertEqual(self.raise_request(effectiveDate=nxt.isoformat()).status_code, 201)

    def test_approval_is_refused_when_the_month_was_finalized_meanwhile(self):
        month_start = _first_of_month(self.today)
        rev_id = self.raise_request(effectiveDate=month_start.isoformat()).json()["id"]
        PayrollMonthClose.objects.create(month=month_start.month, year=month_start.year, finalized_at=timezone.now())
        r = self.decide(self.last_token())
        self.assertEqual((r.status_code, r.json()["code"]), (409, "period_finalized"))
        self.assertEqual(R.objects.get(pk=rev_id).status, R.STATUS_PENDING)
        # rejecting is still possible
        self.assertEqual(self.decide(self.last_token(), "reject", "Too late").status_code, 200)

    def test_a_production_date_inside_a_closed_week_is_refused(self):
        day = self.today - timedelta(days=3)
        ProductionPeriodClose.objects.create(
            cycle="weekly",
            period_start=day - timedelta(days=6),
            period_end=day,
            finalized_at=timezone.now(),
        )
        r = self.raise_request("production", effectiveDate=day.isoformat())
        self.assertEqual(r.status_code, 400, r.content)
        self.assertEqual(r.json()["field"], "effectiveDate")
        ok = self.raise_request("production", effectiveDate=(day + timedelta(days=1)).isoformat())
        self.assertEqual(ok.status_code, 201, ok.content)

    def test_dates_only_move_forward_and_at_most_a_year_ahead(self):
        start = _next_month_start(self.today)
        self.raise_request(effectiveDate=start.isoformat())
        self.decide(self.last_token())
        service.apply_due(start)
        r = self.raise_request(effectiveDate=_first_of_month(self.today).isoformat(), newAmount=36000)
        self.assertEqual(r.status_code, 400, r.content)
        far = self.raise_request(effectiveDate=(self.today + timedelta(days=400)).isoformat(), newAmount=36000)
        self.assertEqual(far.status_code, 400)


# ─────────────────────────────── payroll follows the history ───────────────────────────────


def _approved(emp, kind, previous, new, effective, previous_split=None, new_split=None, status=R.STATUS_APPLIED):
    return R.objects.create(
        employee=emp,
        kind=kind,
        revision_type=R.TYPE_INCREMENT,
        status=status,
        previous_amount=Decimal(previous),
        new_amount=Decimal(new),
        previous_split=previous_split,
        new_split=new_split,
        effective_date=effective,
        reason="test",
        decided_at=timezone.now(),
    )


class PayrollInForceTests(Base):
    def test_history_helpers_staff(self):
        _approved(self.asha, "staff", "30000", "33000", date(2026, 8, 10))
        self.assertEqual(history.salary_on(self.asha, date(2026, 7, 31)), Decimal("30000"))
        self.assertEqual(history.salary_on(self.asha, date(2026, 8, 1)), Decimal("33000"))  # the whole month
        self.assertEqual(history.staff_salary_for_month(self.asha, 9, 2026).amount, Decimal("33000"))
        rows = history.staff_salaries_for_month([self.asha, self.boss], 7, 2026)
        self.assertEqual(rows[self.asha.pk], Decimal("30000"))
        self.assertEqual(rows[self.boss.pk], self.boss.salary_amount)
        # a pending (not approved) change never counts
        other = self._emp("INC004", "Pend", salary="20000.00")
        _approved(other, "staff", "20000", "25000", date(2026, 7, 1), status=R.STATUS_PENDING)
        self.assertEqual(history.salary_on(other, date(2026, 9, 1)), Decimal("20000.00"))

    def test_production_rate_on_counts_the_whole_period(self):
        _approved(self.mani, "production", "600", "650", date(2026, 8, 12), new_split={"basic": 600, "da": 50})
        self.assertEqual(history.production_rate_on(self.mani, date(2026, 8, 11)), Decimal("600"))
        # a week ending after the change pays the new rate for the whole week
        self.assertEqual(
            history.production_rate_for_period(self.mani, date(2026, 8, 10), date(2026, 8, 16)), Decimal("650")
        )
        split = history.production_split_on(self.mani, date(2026, 8, 16))
        self.assertEqual(split, {"shiftSalary": 600.0, "others": 50.0})  # an older eight-part record, read
        before = history.production_split_on(self.mani, date(2026, 8, 9))
        self.assertEqual(before, {"shiftSalary": 600.0, "others": 0.0})
        # the engine sees the week's rate AND its split (PF / ESI follow the shift salary part of that week)
        week = history.production_employee_for_period(self.mani, date(2026, 8, 10), date(2026, 8, 16))
        self.assertEqual((week.salary_per_shift, week.production_split), (Decimal("650"), split))
        self.assertIs(history.production_employee_for_period(self.fm, date(2026, 8, 10), date(2026, 8, 16)), self.fm)
        # no change at all: the profile's rate
        self.assertEqual(history.production_rate_on(self.fm, date(2026, 8, 16)), self.fm.salary_per_shift)

    def test_the_staff_engine_and_the_salary_slip_use_the_salary_of_each_month(self):
        from .payroll_views import _generate_staff_payroll, staff_daily_rate
        from .salary_slip_center import engine as slip_engine

        new_split = {k: float(Decimal(v) * Decimal("1.1")) for k, v in STAFF_SPLIT.items()}
        _approved(self.asha, "staff", "30000", "33000", date(2026, 8, 1), new_split=new_split)
        Employee.objects.filter(pk=self.asha.pk).update(salary_amount=Decimal("33000"))
        self.asha.refresh_from_db()

        july = _generate_staff_payroll(self.asha, 7, 2026)["payroll"]
        august = _generate_staff_payroll(self.asha, 8, 2026)["payroll"]
        self.assertEqual(july.base_salary, Decimal("30000"))
        self.assertEqual(august.base_salary, Decimal("33000"))
        self.asha.refresh_from_db()
        self.assertEqual(self.asha.salary_amount, Decimal("33000.00"))  # the engine never saves the copy
        self.assertLess(staff_daily_rate(self.asha, 7, 2026), staff_daily_rate(self.asha, 8, 2026))

        slip_july = slip_engine.calculate(self.asha, 7, 2026)
        slip_august = slip_engine.calculate(self.asha, 8, 2026)
        self.assertEqual(slip_july["rate"]["monthlySalary"], 30000.0)
        self.assertEqual(slip_august["rate"]["monthlySalary"], 33000.0)

    def test_the_production_engine_pays_the_rate_of_each_week(self):
        from .payroll_views import _generate_production_payroll

        # approved 650 from Wed 12 Aug 2026: the week holding it (Thu 6 - Wed 12 Aug) and later pay 650, earlier 600
        _approved(self.mani, "production", "600", "650", date(2026, 8, 12))
        Employee.objects.filter(pk=self.mani.pk).update(salary_per_shift=Decimal("650"))
        self.mani.refresh_from_db()

        def rate_of(start, end):
            slip = _generate_production_payroll(self.mani, start, end, pay_cycle="weekly")["slip"]
            return Decimal(str(slip.breakdown_details["salaryPerShift"]))

        self.assertEqual(rate_of(date(2026, 7, 30), date(2026, 8, 5)), Decimal("600"))
        self.assertEqual(rate_of(date(2026, 8, 6), date(2026, 8, 12)), Decimal("650"))
        self.assertEqual(rate_of(date(2026, 8, 13), date(2026, 8, 19)), Decimal("650"))
        self.mani.refresh_from_db()
        self.assertEqual(self.mani.salary_per_shift, Decimal("650.00"))  # the engine never saves the copy
        clone = history.production_employee_for_period(self.mani, date(2026, 7, 30), date(2026, 8, 5))
        self.assertIsNot(clone, self.mani)
        self.assertIs(
            history.production_employee_for_period(self.mani, date(2026, 8, 13), date(2026, 8, 19)), self.mani
        )
