"""The Casual Leave and Salary Advance / Term Loan blocks of the staff payroll details page (owner 2026-12-02,
payroll_details_extras.py). Both are read-only: they say what is, and never change the payroll.

Run via: python manage.py test api.tests_payroll_details_extras -v 2
"""

from datetime import date, datetime, time, timezone as dt_timezone
from decimal import Decimal

from django.test import TestCase

from .models import Advance, AdvanceRepayment, CasualLeaveRequest, Employee
from .payroll_details_extras import casual_leave_block, loans_block, overtime_block

NOV, YEAR = 11, 2026
TODAY = date(2026, 12, 2)


def _emp(code="PDX1", kind="staff", join_date="2020-01-15") -> Employee:
    return Employee.objects.create(
        employee_code=code, first_name=code, last_name="Test", employment_type=kind, status="active",
        salary_type="monthly", salary_amount=Decimal("24000.00"), join_date=join_date,
    )  # fmt: skip


def _advance(emp, kind="general", amount="5000", status="approved", repaid="0", approved=datetime(2026, 11, 21), **kw):
    return Advance.objects.create(
        employee=emp, advance_type=kind, amount=Decimal(amount), status=status, total_repaid=Decimal(repaid),
        outstanding=Decimal(amount) - Decimal(repaid), approved_at=approved.replace(tzinfo=dt_timezone.utc), **kw,
    )  # fmt: skip


def _bd(*repayments) -> dict:
    """A stored payroll breakdown whose advance recovery deducted these repayments."""
    return {
        "deductions": {
            "advanceDetails": [
                {"advanceId": r.advance_id, "repaymentId": r.id, "amount": float(r.amount), "notes": None}
                for r in repayments
            ]
        }
    }


class CasualLeaveBlockTests(TestCase):
    def test_eligible_staff_with_an_approved_day_and_a_waiting_half_day(self):
        emp = _emp()
        CasualLeaveRequest.objects.create(employee=emp, date=date(2026, 11, 20), status="pending", portion="first_half")
        CasualLeaveRequest.objects.create(employee=emp, date=date(2026, 11, 12), status="approved", portion="full")
        CasualLeaveRequest.objects.create(employee=emp, date=date(2026, 11, 25), status="rejected", portion="full")
        CasualLeaveRequest.objects.create(employee=emp, date=date(2026, 10, 7), status="approved", portion="full")

        block = casual_leave_block(emp, YEAR, NOV, today=TODAY)

        self.assertTrue(block["eligible"])
        self.assertIsNone(block["reason"])
        self.assertEqual((block["usedDays"], block["pendingDays"]), (1, 0.5))
        self.assertEqual(
            [(d["date"], d["portion"], d["status"]) for d in block["days"]],
            [("2026-11-12", "full", "approved"), ("2026-11-20", "first_half", "pending")],
        )
        self.assertEqual(block["days"][1]["portionLabel"], "Half day (first half)")
        self.assertIsInstance(block["remaining"], (int, float))

    def test_nothing_taken_in_the_month(self):
        block = casual_leave_block(_emp(), YEAR, NOV, today=TODAY)
        self.assertEqual((block["usedDays"], block["pendingDays"], block["days"]), (0, 0, []))

    def test_too_new_for_casual_leave_says_from_when(self):
        # joined 15 Aug 2026: the default policy asks 6 completed months, so 15 Feb 2027; November is judged on its last day
        block = casual_leave_block(_emp(join_date="2026-08-15"), YEAR, NOV, today=TODAY)
        self.assertFalse(block["eligible"])
        self.assertEqual(block["reasonCode"], "under_service")
        self.assertEqual(block["eligibleFrom"], "2027-02-15")
        self.assertTrue(block["reason"].startswith("Eligible from 15 Feb 2027 ("))
        self.assertIsNone(block["remaining"])

    def test_no_join_date_and_production_are_not_eligible(self):
        self.assertEqual(casual_leave_block(_emp(join_date=None), YEAR, NOV, today=TODAY)["reasonCode"], "no_join_date")
        production = casual_leave_block(_emp("PDX2", kind="production"), YEAR, NOV, today=TODAY)
        self.assertEqual((production["eligible"], production["reasonCode"]), (False, "not_staff"))


class LoansBlockTests(TestCase):
    def setUp(self):
        self.emp = _emp()

    def test_a_salary_advance_deducted_by_this_payroll(self):
        adv = _advance(self.emp, amount="5000", repayment_start_month=NOV, repayment_start_year=YEAR)
        rep = AdvanceRepayment.objects.create(advance=adv, month=NOV, year=YEAR, amount=Decimal("5000"))

        loans = loans_block(self.emp, YEAR, NOV, _bd(rep))

        self.assertIsNone(loans["termLoan"])
        card = loans["salaryAdvance"]
        self.assertEqual(
            (card["label"], card["amount"], card["monthDue"], card["deducted"], card["state"]),
            ("Salary Advance", 5000.0, 5000.0, 5000.0, "deducted"),
        )
        self.assertEqual(card["advances"][0]["takenOn"], "2026-11-21")

    def test_a_term_loan_instalment_the_payroll_did_not_deduct(self):
        adv = _advance(
            self.emp, kind="term", amount="30000", emi_amount=Decimal("5000"), repayment_months=6,
            repayment_start_month=NOV, repayment_start_year=YEAR, approved=datetime(2026, 10, 30),
        )  # fmt: skip
        AdvanceRepayment.objects.create(advance=adv, month=NOV, year=YEAR, amount=Decimal("5000"))
        AdvanceRepayment.objects.create(advance=adv, month=12, year=YEAR, amount=Decimal("5000"))

        card = loans_block(self.emp, YEAR, NOV, {})["termLoan"]

        self.assertEqual((card["amount"], card["monthDue"], card["deducted"]), (30000.0, 5000.0, 0.0))
        self.assertEqual(card["state"], "not_deducted")
        item = card["advances"][0]
        self.assertEqual((item["emi"], item["months"], item["startsIn"], item["nextDue"]), (5000.0, 6, "Nov 2026", "Dec 2026"))

    def test_a_running_term_loan_with_nothing_due_in_the_month(self):
        adv = _advance(
            self.emp, kind="term", amount="10000", emi_amount=Decimal("5000"), repayment_months=2,
            repayment_start_month=1, repayment_start_year=2027, approved=datetime(2026, 11, 3),
        )  # fmt: skip
        AdvanceRepayment.objects.create(advance=adv, month=1, year=2027, amount=Decimal("5000"))

        card = loans_block(self.emp, YEAR, NOV, {})["termLoan"]

        self.assertEqual((card["monthDue"], card["deducted"], card["state"]), (0.0, 0.0, "nothing_due"))
        self.assertEqual(card["advances"][0]["nextDue"], "Jan 2027")

    def test_both_cards_when_both_were_taken(self):
        general = _advance(self.emp, amount="4000")
        term = _advance(self.emp, kind="term", amount="12000", emi_amount=Decimal("2000"))
        g = AdvanceRepayment.objects.create(advance=general, month=NOV, year=YEAR, amount=Decimal("4000"))
        AdvanceRepayment.objects.create(advance=term, month=NOV, year=YEAR, amount=Decimal("2000"))

        loans = loans_block(self.emp, YEAR, NOV, _bd(g))

        self.assertEqual(loans["salaryAdvance"]["state"], "deducted")
        self.assertEqual(loans["termLoan"]["state"], "not_deducted")

    def test_no_card_for_what_does_not_concern_the_month(self):
        # repaid in October (closed), still waiting for HR, rejected, and one approved only after November
        old = _advance(self.emp, amount="3000", status="closed", repaid="3000", approved=datetime(2026, 9, 21))
        AdvanceRepayment.objects.create(advance=old, month=10, year=YEAR, amount=Decimal("3000"), is_processed=True)
        _advance(self.emp, amount="2000", status="pending")
        _advance(self.emp, kind="term", amount="9000", status="rejected")
        _advance(self.emp, kind="term", amount="9000", approved=datetime(2026, 12, 1))

        self.assertEqual(loans_block(self.emp, YEAR, NOV, {}), {"salaryAdvance": None, "termLoan": None})

    def test_another_employees_repayment_in_the_breakdown_is_ignored(self):
        other = _emp("PDX9")
        adv = _advance(other, amount="1000")
        rep = AdvanceRepayment.objects.create(advance=adv, month=NOV, year=YEAR, amount=Decimal("1000"))
        self.assertEqual(loans_block(self.emp, YEAR, NOV, _bd(rep)), {"salaryAdvance": None, "termLoan": None})


class OvertimeBlockTests(TestCase):
    """The Overtime card of Pay & deductions (owner 2026-12-02): the month's OT days with their values and claims."""

    def setUp(self):
        from .models import OvertimeRecord

        self.emp = _emp("PDOT1")
        self.t1 = OvertimeRecord.objects.create(
            employee=self.emp, date=date(2026, 11, 9), shift_end_time=time(17, 30), last_punch_out=time(18, 45),
            ot_minutes=75, status=OvertimeRecord.STATUS_AUTO, ot_type=OvertimeRecord.OT_TYPE_ALLOWANCE,
            allowance_minutes=30,
        )  # fmt: skip
        self.t2 = OvertimeRecord.objects.create(
            employee=self.emp, date=date(2026, 11, 10), shift_end_time=time(17, 30), last_punch_out=time(20, 0),
            ot_minutes=150, status=OvertimeRecord.STATUS_DETECTED, ot_type=OvertimeRecord.OT_TYPE_SHIFT,
            suggested_shifts=Decimal("0.25"), shifts=Decimal("0.50"),
        )  # fmt: skip

    def claim(self, record, status="pending"):
        from .models import HolidayWorkClaim

        return HolidayWorkClaim.objects.create(
            employee=self.emp, kind=HolidayWorkClaim.KIND_OT_SHIFT, work_date=record.date, overtime_record=record,
            shifts=Decimal("0.50"), status=status, raised_by_role="employee", requested_by="PDOT1 Test",
            approval_trail=[],
        )  # fmt: skip

    def test_totals_values_and_unclaimed_days(self):
        block = overtime_block(self.emp, YEAR, NOV, Decimal("0"), today=TODAY)
        self.assertEqual((block["days"], block["totalMinutes"], block["totalText"]), (2, 225, "3 h 45 min"))
        self.assertEqual(block["type1"], {"days": 1, "allowanceMinutes": 30})
        self.assertEqual(block["type2"], {"days": 1, "shifts": 0.5})
        self.assertEqual((block["claimed"], block["unclaimed"], block["expired"]), (0, 2, 0))
        t1, t2 = block["records"]
        self.assertEqual(
            (t1["date"], t1["otText"], t1["type"], t1["valueText"], t1["state"], t1["claimBy"]),
            ("2026-11-09", "1 h 15 min", "type1", "30 min late-in allowance", "unclaimed", "2026-12-08"),
        )
        self.assertEqual((t2["type"], t2["valueText"], t2["lastPunch"], t2["claim"]), ("type2", "0.50 shift", "20:00", None))
        self.assertEqual(block["claims"], [])

    def test_a_claimed_day_shows_its_claim_and_the_history_lists_it(self):
        claim = self.claim(self.t2)
        block = overtime_block(self.emp, YEAR, NOV, Decimal("0"), today=TODAY)
        self.assertEqual((block["claimed"], block["pending"], block["unclaimed"]), (1, 1, 1))
        row = block["records"][1]
        self.assertEqual((row["state"], row["claim"]["id"], row["claim"]["status"]), ("pending", claim.id, "pending"))
        self.assertTrue(row["claim"]["statusLabel"])
        self.assertEqual([c["id"] for c in block["claims"]], [claim.id])
        self.assertEqual(block["claims"][0]["otDate"], "2026-11-10")

    def test_after_the_claim_deadline_an_unclaimed_day_has_expired(self):
        block = overtime_block(self.emp, YEAR, NOV, Decimal("0"), today=date(2026, 12, 9))
        self.assertEqual((block["unclaimed"], block["expired"]), (0, 2))
        self.assertEqual({r["state"] for r in block["records"]}, {"expired"})

    def test_a_month_without_overtime(self):
        block = overtime_block(_emp("PDOT2"), YEAR, NOV, Decimal("0"), today=TODAY)
        self.assertEqual((block["days"], block["totalText"], block["records"], block["claims"]), (0, "0 min", [], []))
