"""Loan & Advance -> Emergency Term Loan (owner 2026-12-05; api/emergency_loan/).

HR-only records, no amount limit, 1-12 month EMI tenure (HR's choice), EMI = amount / tenure, its own rules, the Normal
Method's manual forwarding to the MD / Auditor / Accounts, and a staff payroll deduction line of its own that never
touches the Salary Advance / Term Loan figures.

Run via: python manage.py test api.tests_emergency_loan
"""

from decimal import Decimal

from django.test import TestCase

from .attendance_final import _holiday_dates_for_month
from .emergency_loan import service
from .jwt_utils import sign_token
from .models import (
    Advance,
    AdvanceRepayment,
    EmergencyLoan,
    EmergencyLoanRepayment,
    EmergencyLoanSettings,
    HRUser,
    SalarySlip,
)
from .payroll_views import _generate_staff_payroll
from .tests_payroll_engine import MONTH, YEAR, _configure, _present_all, _production, _staff

URL = "/api/emergency-loans"
ISSUED = f"{YEAR:04d}-{MONTH - 1:02d}-10"  # the month before the payroll month: the first EMI falls in MONTH


def _token(user) -> dict:
    return {"HTTP_AUTHORIZATION": f"Bearer {sign_token({'role': 'hr', 'hrUserId': user.id, 'name': user.username})}"}


class EmergencyLoanTests(TestCase):
    def setUp(self):
        _configure(staff_pf_rules=[], staff_esi_rules=[], attendance_mode="simple")
        self.addCleanup(_holiday_dates_for_month.cache_clear)
        _holiday_dates_for_month.cache_clear()
        self.admin = HRUser.objects.create(username="etl_admin", password_hash="x", is_super_admin=True)
        self.auth = _token(self.admin)
        self.emp = _staff(code="ETL1", salary="30000.00")

    # ── helpers ──
    def post(self, path="", body=None):
        return self.client.post(f"{URL}{path}", body or {}, content_type="application/json", **self.auth)

    def create(self, amount="10000", months=3, **extra):
        body = {"employeeId": self.emp.id, "amount": amount, "tenureMonths": months, "issuedOn": ISSUED, **extra}
        res = self.post("", body)
        self.assertEqual(res.status_code, 201, res.content)
        return res.json()

    def approve(self, loan_id, **body):
        res = self.post(f"/{loan_id}/approve", body)
        self.assertEqual(res.status_code, 200, res.content)
        return res.json()

    # ── create ──
    def test_create_numbers_the_loan_works_out_the_emi_and_starts_the_month_after_the_issue(self):
        data = self.create("10000", 3, purpose="Medical emergency")
        self.assertEqual(data["status"], "pending")
        self.assertTrue(data["loanNumber"].startswith("ETL/") and data["loanNumber"].endswith("/0001"))
        self.assertEqual((data["amount"], data["tenureMonths"], data["emiAmount"]), (10000.0, 3, 3334.0))
        self.assertEqual((data["repaymentStartMonth"], data["repaymentStartYear"]), (MONTH, YEAR))
        self.assertEqual((data["outstanding"], data["totalRepaid"]), (10000.0, 0.0))
        self.assertEqual(data["history"][0]["action"], "created")
        # no schedule until it is approved
        self.assertFalse(EmergencyLoanRepayment.objects.filter(loan_id=data["id"]).exists())

    def test_there_is_no_amount_limit_and_the_tenure_is_1_to_12_months(self):
        self.assertEqual(self.create("2500000", 12)["emiAmount"], 208334.0)  # far above the 30,000 salary
        EmergencyLoan.objects.all().delete()
        res = self.post("", {"employeeId": self.emp.id, "amount": "1000", "tenureMonths": 13, "issuedOn": ISSUED})
        self.assertEqual((res.status_code, res.json()["field"]), (400, "tenureMonths"))
        res = self.post("", {"employeeId": self.emp.id, "amount": "0", "tenureMonths": 3, "issuedOn": ISSUED})
        self.assertEqual((res.status_code, res.json()["field"]), (400, "amount"))

    def test_staff_only_and_one_open_loan_at_a_time(self):
        worker = _production(code="ETLP")
        res = self.post("", {"employeeId": worker.id, "amount": "1000", "tenureMonths": 2, "issuedOn": ISSUED})
        self.assertEqual((res.status_code, res.json()["code"]), (400, "not_staff"))
        first = self.create()
        res = self.post("", {"employeeId": self.emp.id, "amount": "500", "tenureMonths": 1, "issuedOn": ISSUED})
        self.assertEqual((res.status_code, res.json()["code"]), (400, "open_loan"))
        # a rejected one is not open
        self.assertEqual(self.post(f"/{first['id']}/reject", {"remark": "Not needed"}).status_code, 200)
        self.create("500", 1)

    def test_the_settings_change_the_rules(self):
        res = self.client.put(
            f"{URL}/settings",
            {"maxTenureMonths": 6, "emiRounding": "paise", "oneOpenAtATime": False},
            content_type="application/json",
            **self.auth,
        )
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual((res.json()["maxTenureMonths"], res.json()["emiRounding"]), (6, "paise"))
        res = self.post("", {"employeeId": self.emp.id, "amount": "1000", "tenureMonths": 7, "issuedOn": ISSUED})
        self.assertEqual(res.status_code, 400)
        self.assertEqual(self.create("1000", 3)["emiAmount"], 333.33)
        self.create("1000", 3)  # a second open loan is allowed now
        bad = self.client.put(f"{URL}/settings", {"maxTenureMonths": 13}, content_type="application/json", **self.auth)
        self.assertEqual((bad.status_code, bad.json()["field"]), (400, "maxTenureMonths"))
        self.assertEqual(EmergencyLoanSettings.objects.get().max_tenure_months, 6)

    # ── decisions ──
    def test_approve_schedules_the_whole_amount_and_reject_needs_a_reason(self):
        loan = self.create("10000", 3)
        data = self.approve(loan["id"])
        self.assertEqual(data["status"], "approved")
        emis = [(r["instalment"], r["month"], r["amount"]) for r in data["repayments"]]
        self.assertEqual(emis, [(1, MONTH, 3334.0), (2, MONTH + 1, 3334.0), (3, MONTH + 2, 3332.0)])
        self.assertEqual((data["remainingEmis"], data["lastEmi"]), (3, f"{YEAR:04d}-{MONTH + 2:02d}"))

        other = _staff(code="ETL2")
        res = self.post("", {"employeeId": other.id, "amount": "900", "tenureMonths": 3, "issuedOn": ISSUED})
        res = self.post(f"/{res.json()['id']}/reject", {"remark": ""})
        self.assertEqual((res.status_code, res.json()["code"]), (400, "remark"))

    def test_reopen_only_before_anything_is_repaid(self):
        loan = self.approve(self.create("3000", 3)["id"])
        res = self.post(f"/{loan['id']}/reopen", {"remark": "Wrong month"})
        self.assertEqual((res.status_code, res.json()["status"]), (200, "pending"))
        self.assertFalse(EmergencyLoanRepayment.objects.filter(loan_id=loan["id"]).exists())
        self.approve(loan["id"])
        self.post(f"/{loan['id']}/payments", {"amount": "500", "paymentMethod": "cash", "paidOn": ISSUED})
        res = self.post(f"/{loan['id']}/reopen", {})
        self.assertEqual((res.status_code, res.json()["code"]), (409, "repaid"))

    def test_forwarding_marks_and_undo(self):
        loan = self.create()
        res = self.post(f"/{loan['id']}/forward", {"to": "md", "note": "Signed copy sent"})
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.json()["forwarding"]["md"]["note"], "Signed copy sent")
        self.assertIsNone(res.json()["forwarding"]["auditor"])
        res = self.post("/forward-bulk", {"ids": [loan["id"]], "to": "auditor"})
        self.assertEqual(res.json()["done"], [loan["id"]])
        res = self.post(f"/{loan['id']}/forward", {"to": "md", "undo": True})
        self.assertIsNone(res.json()["forwarding"]["md"])
        self.assertIsNotNone(res.json()["forwarding"]["auditor"])
        self.assertEqual(self.post(f"/{loan['id']}/forward", {"to": "bank"}).status_code, 400)

    # ── payroll ──
    def test_payroll_deducts_the_emi_as_its_own_line_and_never_twice(self):
        # a Term Loan EMI in the same month stays in the advance line, untouched
        adv = Advance.objects.create(
            employee=self.emp, advance_type="term", amount=Decimal("2000"), outstanding=Decimal("2000"),
            status="approved",
        )  # fmt: skip
        AdvanceRepayment.objects.create(advance=adv, month=MONTH, year=YEAR, amount=Decimal("1000"))
        loan = self.approve(self.create("10000", 3)["id"])
        _present_all(self.emp)
        _generate_staff_payroll(self.emp, MONTH, YEAR)
        slip = SalarySlip.objects.get(employee=self.emp, month=MONTH, year=YEAR)
        self.assertEqual(
            (slip.advance_deduction, slip.emergency_loan_deduction), (Decimal("1000.00"), Decimal("3334.00"))
        )
        deductions = slip.breakdown_details["deductions"]
        self.assertEqual((deductions["advances"], deductions["emergencyTermLoan"]), (1000.0, 3334.0))
        self.assertEqual(deductions["emergencyLoanDetails"][0]["loanNumber"], loan["loanNumber"])
        self.assertEqual(slip.total_deductions, Decimal("4334.00"))
        self.assertEqual(slip.net_salary, slip.gross_salary + slip.bonuses - slip.total_deductions)
        row = EmergencyLoan.objects.get(pk=loan["id"])
        self.assertEqual((row.total_repaid, row.outstanding), (Decimal("3334.00"), Decimal("6666.00")))

        # Generate again: the same EMI is deducted again (not dropped), and not counted repaid a second time
        _generate_staff_payroll(self.emp, MONTH, YEAR)
        slip.refresh_from_db()
        row.refresh_from_db()
        self.assertEqual(slip.emergency_loan_deduction, Decimal("3334.00"))
        self.assertEqual(row.outstanding, Decimal("6666.00"))
        detail = self.client.get(f"{URL}/{loan['id']}?month={MONTH}&year={YEAR}", **self.auth).json()
        self.assertEqual((detail["monthDeduction"]["status"], detail["repaidEmis"]), ("deducted", 1))

    def test_the_last_emi_closes_the_loan(self):
        loan = self.approve(self.create("1000", 1)["id"])
        _present_all(self.emp)
        _generate_staff_payroll(self.emp, MONTH, YEAR)
        row = EmergencyLoan.objects.get(pk=loan["id"])
        self.assertEqual((row.status, row.outstanding), ("closed", Decimal("0.00")))
        self.assertIn("completed", [e.action for e in row.events.all()])

    def test_a_direct_payment_shortens_the_remaining_emis(self):
        loan = self.approve(self.create("9000", 3)["id"])  # 3,000 x 3
        res = self.post(f"/{loan['id']}/payments", {"amount": "4000", "paymentMethod": "gpay", "paidOn": ISSUED})
        self.assertEqual(res.status_code, 201, res.content)
        data = res.json()
        self.assertEqual((data["outstanding"], data["totalRepaid"]), (5000.0, 4000.0))
        left = [r["amount"] for r in data["repayments"] if not r["isProcessed"]]
        self.assertEqual(left, [3000.0, 2000.0])  # the EMI stays; the tenure shortens
        over = self.post(f"/{loan['id']}/payments", {"amount": "6000", "paymentMethod": "cash", "paidOn": ISSUED})
        self.assertEqual((over.status_code, over.json()["field"]), (400, "amount"))
        done = self.post(f"/{loan['id']}/payments", {"amount": "5000", "paymentMethod": "bank", "paidOn": ISSUED})
        self.assertEqual(done.json()["status"], "closed")
        # a payment HR recorded is never a payroll deduction
        self.assertEqual(service.payroll_lines(self.emp, MONTH, YEAR)[0], Decimal("0.00"))

    def test_only_a_pending_loan_is_edited_or_deleted(self):
        loan = self.create("6000", 3)
        res = self.client.put(f"{URL}/{loan['id']}", {"tenureMonths": 6}, content_type="application/json", **self.auth)
        self.assertEqual((res.status_code, res.json()["emiAmount"]), (200, 1000.0))
        self.approve(loan["id"])
        res = self.client.put(f"{URL}/{loan['id']}", {"amount": 1}, content_type="application/json", **self.auth)
        self.assertEqual((res.status_code, res.json()["code"]), (409, "not_pending"))
        self.assertEqual(self.client.delete(f"{URL}/{loan['id']}", **self.auth).status_code, 409)

    def test_an_account_without_the_approval_right_cannot_decide(self):
        from .models import Role

        role = Role.objects.create(
            name="ETL viewer", permissions={"settlement": "edit"}, approvals={"advance_emergency": False}
        )
        user = HRUser.objects.create(username="etl_clerk", password_hash="x", role=role)
        loan = self.create()
        res = self.client.post(f"{URL}/{loan['id']}/approve", {}, content_type="application/json", **_token(user))
        self.assertEqual((res.status_code, res.json()["code"]), (403, "approval_not_permitted"))
        # ...while the Salary Advance / Term Loan switches are untouched by the new one
        from . import hr_access

        self.assertNotIn("advance_emergency", hr_access.ALIASES["advance"])
