"""The employee apps' transparency additions (owner 2026-11-28, employee_transparency.py):

  A. Loan & Advance `amountStory` on GET /api/my/advances[/<id>]: an HR-raised request, the Salary Advance rounding through
     the real Automation Method (asked 7,300 -> limit 7,600 -> 7,500), a reduction by the management and the auditor with
     their remarks (and a rework round listed once), a Term Loan (never rounded), a waiting request (review steps private).
  B. Casual Leave `summary` on GET /api/casual-leaves/my-eligibility and /history: every figure off the cl_balance ledger
     (monthly + carry from 1 Jan; days-based service with no carry and lapsed months).
  C. Salary slip `casualLeave` on GET /api/my/salary-slips/<id>/breakdown and each row of GET /api/my/salary-slips: from the
     STORED slip only - worked pay + Casual Leave pay + holiday pay = the earned salary (no double count), a Casual Leave
     approved after the slip was made is not paid on it, an older slip without its days gives days only.

Run via: DB_NAME=uktex_apps python manage.py test api.tests_employee_app_transparency --noinput
"""

from datetime import date, datetime, timezone as dt_timezone
from decimal import Decimal
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase

from . import cl_balance
from .attendance_final import _holiday_dates_for_month
from .employee_transparency import NORMAL_NOT_ROUNDED, TERM_NOT_ROUNDED
from .jwt_utils import sign_token
from .models import (
    Advance,
    AttendanceDayRecord,
    CasualLeavePolicy,
    CasualLeaveRequest,
    Employee,
    PayrollSettings,
    SalarySlip,
    SettlementBatch,
    SettlementBatchItem,
    SettlementSettings,
)
from .payroll_views import _generate_staff_payroll
from .tests_mobile_settlement import DAY as OCT_DAY, _Base as SettleBase, on
from .tests_payroll_insights import WORKING, _configure, _staff
from .tests_settlement_automation import _FlowBase, _sent


def _bearer(payload: dict) -> dict:
    return {"HTTP_AUTHORIZATION": f"Bearer {sign_token(payload)}"}


def _stages(story: dict) -> list[str]:
    return [s["stage"] for s in story["steps"]]


def _at(day: int, hour: int = 6) -> datetime:
    return datetime(2026, 10, day, hour, 0, tzinfo=dt_timezone.utc)


# ═════════════════════════════════════════════════════════════════════════════
#  A. Loan & Advance
# ═════════════════════════════════════════════════════════════════════════════


class _StoryBase(SettleBase):
    """Ravi (AD1, 30,000 a month); every 1st-20th earning is 24,000 (the fake calculator), so the limit is 12,000."""

    def setUp(self):
        super().setUp()
        for target in ("api.whatsapp_approvals.notify_decision", "api.approval_workflow.notify_new_request"):
            p = patch(target)
            p.start()
            self.addCleanup(p.stop)

    def story(self, pk: int, day: date = date(2026, 10, 26)) -> dict:
        with on(day):
            r = self.client.get(f"/api/my/advances/{pk}", **self.me)
        self.assertEqual(r.status_code, 200, r.content)
        listed = self.mine_row(pk, day)
        self.assertEqual(listed["amountStory"], r.json()["amountStory"])  # the list and the detail say the same
        return r.json()["amountStory"]

    def mine_row(self, pk: int, day: date = date(2026, 10, 26)) -> dict:
        with on(day):
            rows = self.client.get("/api/my/advances", **self.me).json()
        return next(a for a in rows if a["id"] == pk)

    def automation(self):
        row = SettlementSettings.objects.order_by("id").first() or SettlementSettings.objects.create()
        row.method = "automation"
        row.save()


class AdvanceStoryTests(_StoryBase):
    def test_hr_raised_request_reduced_by_hr_in_the_normal_method(self):
        with on(OCT_DAY):
            r = self.client.post(
                "/api/advances",
                {"employeeId": self.emp.id, "advanceType": "general", "amount": 10000, "purpose": "Medical bills"},
                content_type="application/json",
                **self.hr,
            )
        self.assertEqual(r.status_code, 201, r.content)
        pk = r.json()["id"]
        Advance.objects.filter(pk=pk).update(created_at=_at(21))
        # waiting: nothing decided yet, no rounding in the Normal Method
        s = self.story(pk)
        self.assertEqual((s["raisedBy"], s["method"], s["isFinal"], s["finalApproved"]), ("hr", "normal", False, None))
        self.assertEqual(_stages(s), ["requested"])
        self.assertEqual((s["steps"][0]["by"], s["steps"][0]["reason"]), ("HR", "HR raised this request for you."))

        r = self.hr_put(pk, {"status": "approved", "amount": 8000, "decisionRemark": "Budget this month"})
        self.assertEqual(r.status_code, 200, r.content)
        s = self.story(pk)
        row = self.mine_row(pk)
        self.assertEqual((s["requested"], s["eligibleLimit"], s["finalApproved"]), (10000.0, 12000.0, 8000.0))
        self.assertEqual(
            s["limitBasis"], "50% of the ₹24,000 salary you earned from 1 to 20 October 2026 (24 paid days)."
        )
        self.assertEqual((s["roundingApplies"], s["rounded"], s["roundingNote"]), (False, False, NORMAL_NOT_ROUNDED))
        self.assertEqual((s["beforeRounding"], s["afterRounding"], s["difference"]), (None, None, -2000.0))
        self.assertEqual(_stages(s), ["requested", "hr_review", "final"])
        hr = s["steps"][1]
        self.assertEqual(
            (hr["by"], hr["action"], hr["from"], hr["to"], hr["remark"]),
            ("HR", "reduced", 10000.0, 8000.0, "Budget this month"),
        )
        self.assertEqual(hr["name"], row["approvedBy"])  # only the name the apps already show
        self.assertEqual(s["reductionReason"], "HR: Budget this month.")
        self.assertEqual(s["remarks"], [{"stage": "hr_review", "role": "hr", "by": "HR", "text": "Budget this month",
                                         "at": hr["at"]}])  # fmt: skip
        # every key the apps read before is still there
        for key in ("timeline", "schedule", "requestedAmount", "approvedAmount", "approvedLess", "reviewStatus"):
            self.assertIn(key, row)

    def test_a_term_loan_is_never_rounded(self):
        pk = self.term(10000, 5).json()["id"]
        Advance.objects.filter(pk=pk).update(created_at=_at(21))
        self.assertEqual(self.hr_put(pk, {"status": "approved"}).status_code, 200)
        s = self.story(pk)
        self.assertEqual((s["type"], s["roundingApplies"], s["rounded"]), ("term", False, False))
        self.assertEqual((s["roundingNote"], s["beforeRounding"], s["afterRounding"]), (TERM_NOT_ROUNDED, None, None))
        self.assertEqual(
            (s["eligibleLimit"], s["limitBasis"]), (30000.0, "100% of your fixed monthly salary of ₹30,000.")
        )
        self.assertEqual(_stages(s), ["requested", "hr_review", "final"])
        self.assertEqual(
            (s["finalApproved"], s["reductionReason"], s["steps"][1]["action"]), (10000.0, None, "approved")
        )

    def test_a_rejection_says_why(self):
        pk = self.general(5000).json()["id"]
        Advance.objects.filter(pk=pk).update(created_at=_at(21))
        self.hr_put(pk, {"status": "rejected", "decisionRemark": "Already took one this year"})
        s = self.story(pk)
        self.assertEqual((s["finalApproved"], s["isFinal"]), (None, True))
        self.assertEqual(s["rejectionReason"], "HR: Already took one this year")
        self.assertEqual((s["steps"][-1]["action"], s["steps"][-1]["to"]), ("rejected", None))

    def _decided_in_review(self, pk, *, md_amount, md_remark, auditor=None, trail=None, history=None):
        """A request decided in the Automation Method (stored as the workflow stores it), 7,300 asked, limit 7,600."""
        batch = SettlementBatch.objects.create(
            month=10, year=2026, advance_type="general", number=1, stage="completed", md_round=2 if trail else 1,
            forwarded_at=_at(23), md_confirmed_at=_at(24), finalized_at=_at(24, 9), history=history or [],
        )  # fmt: skip
        a, a_amount, a_remark = auditor or ("", None, "")
        effective = a_amount if a == "reduce" else md_amount
        SettlementBatchItem.objects.create(
            batch=batch, advance_id=pk, rounded_amount=Decimal("7500"), rounding_limit=Decimal("7600"),
            hr_action="reduce" if trail else "approve", hr_amount=md_amount if trail else None,
            hr_note=md_remark if trail else "", md_decision="approved", md_amount=md_amount, md_remark=md_remark,
            md_decided_at=_at(24, 3), final_decision="approved", final_amount=md_amount, auditor_action=a,
            auditor_amount=a_amount, auditor_remark=a_remark, auditor_at=_at(25) if a else None, trail=trail or [],
            applied=True,
        )  # fmt: skip
        Advance.objects.filter(pk=pk).update(
            status="approved", amount=effective, outstanding=effective, approved_by="Auditor",
            approved_at=_at(25, 9), decided_at=_at(25, 9), decision_remark=a_remark or md_remark, earned_limit=8500,
        )  # fmt: skip

    def test_management_and_auditor_reductions_with_their_remarks(self):
        pk = self.general(7300).json()["id"]
        Advance.objects.filter(pk=pk).update(created_at=_at(21))
        self._decided_in_review(
            pk,
            md_amount=Decimal("6000"),
            md_remark="Pending canteen dues",
            auditor=("reduce", Decimal("5000"), "Leave in the 1st-20th"),
        )
        s = self.story(pk)
        self.assertEqual(
            (s["method"], s["eligibleLimit"], s["beforeRounding"], s["afterRounding"]),
            ("automation", 7600.0, 7300.0, 7500.0),
        )
        self.assertEqual(
            [(x["stage"], x["by"], x["action"], x["from"], x["to"]) for x in s["steps"]],
            [
                ("requested", "You", "requested", None, 7300.0),
                ("rounding", "Company policy", "rounded_up", 7300.0, 7500.0),
                ("hr_review", "HR", "approved", 7500.0, 7500.0),
                ("md_review", "Management", "reduced", 7500.0, 6000.0),
                ("auditor_review", "Auditor", "reduced", 6000.0, 5000.0),
                ("final", "HR", "approved", 7300.0, 5000.0),
            ],
        )  # fmt: skip
        self.assertEqual(s["finalApproved"], 5000.0)
        self.assertEqual(s["reductionReason"], "Management: Pending canteen dues. Auditor: Leave in the 1st-20th.")
        self.assertEqual(
            [(r["by"], r["text"]) for r in s["remarks"]],
            [("Management", "Pending canteen dues"), ("Auditor", "Leave in the 1st-20th")],
        )
        # by role only: no reviewer's name anywhere in the story (the timeline's own rule stays: approvedBy null)
        self.assertTrue(all(x["name"] is None for x in s["steps"]))
        self.assertIsNone(self.mine_row(pk)["approvedBy"])

    def test_a_rework_round_lists_each_decision_once_and_each_remark_where_it_was_written(self):
        pk = self.general(7300).json()["id"]
        Advance.objects.filter(pk=pk).update(created_at=_at(21))
        md_at = _at(24, 3).isoformat()
        trail = [
            {"at": _at(23).isoformat(), "by": "Meena HR", "role": "hr", "round": 1, "action": "approve", "amount": None,
             "remark": ""},
            {"at": md_at, "by": "Ravi Shankar", "role": "md", "round": 1, "action": "approved", "amount": 6000.0,
             "remark": "Pending canteen dues"},
        ]  # fmt: skip
        history = [{"at": _at(24, 5).isoformat(), "by": "Meena HR", "action": "md_resubmitted", "note": ""}]
        # HR accepted the management's 6,000 (its note copied over); the management's decision stays as it was
        self._decided_in_review(
            pk, md_amount=Decimal("6000"), md_remark="Pending canteen dues", trail=trail, history=history
        )
        s = self.story(pk)
        self.assertEqual(
            [(x["stage"], x["action"], x["to"], x["remark"], x["round"]) for x in s["steps"][2:]],
            [
                ("hr_review", "approved", 7500.0, None, 1),
                ("md_review", "reduced", 6000.0, "Pending canteen dues", 1),
                ("hr_review", "approved", 6000.0, None, 2),
                ("final", "approved", 6000.0, None, None),
            ],
        )
        self.assertEqual(s["reductionReason"], "Management: Pending canteen dues.")
        self.assertEqual([r["by"] for r in s["remarks"]], ["Management"])
        self.assertNotIn("Ravi", str(s))
        self.assertNotIn("Meena", str(s))

    def test_waiting_requests_show_what_is_fixed_and_keep_the_review_private(self):
        self.automation()
        pk = self.general(7300).json()["id"]
        Advance.objects.filter(pk=pk).update(created_at=_at(21), earned_limit=Decimal("7600"))
        # not in a batch yet: the rounding HR Review will work out, not final
        s = self.story(pk)
        self.assertEqual((s["method"], s["isFinal"], s["roundingIsFinal"]), ("automation", False, False))
        self.assertEqual((s["afterRounding"], s["finalApproved"]), (7500.0, None))
        self.assertEqual(_stages(s), ["requested", "rounding"])
        # forwarded with a management decision pre-filled: still only the ask and the (now frozen) rounding
        batch = SettlementBatch.objects.create(
            month=10, year=2026, advance_type="general", number=1, stage="md_review", forwarded_at=_at(23)
        )
        SettlementBatchItem.objects.create(
            batch=batch, advance_id=pk, rounded_amount=Decimal("7500"), rounding_limit=Decimal("7600"),
            hr_action="reduce", hr_amount=Decimal("7000"), hr_note="Dues", md_decision="approved",
            md_amount=Decimal("7000"), md_remark="Dues",
        )  # fmt: skip
        s = self.story(pk)
        self.assertEqual((s["isFinal"], s["roundingIsFinal"], _stages(s)), (False, True, ["requested", "rounding"]))
        self.assertNotIn("Dues", str(s))
        self.assertNotIn("Management", str(s))


class RoundingStoryTests(_FlowBase):
    """The real Automation Method (February 2026): 7,300 asked, the limit 7,600, paid 7,500."""

    def test_asked_7300_limit_7600_rounded_up_to_7500(self):
        with patch("api.whatsapp_approvals.notify_decision"), patch("api.approval_workflow.notify_new_request"):
            self.automation()
            pk = self.apply(self.a, "general", 7300)
            Advance.objects.filter(pk=pk).update(earned_limit=Decimal("7600"))
            batch = self.month()["batches"][0]
            item, bid = batch["items"][0]["id"], batch["id"]
            self.post(
                f"/api/settlement-automation/batches/{bid}/hr-review-bulk", {"itemIds": [item], "action": "approve"}
            )
            self.post(f"/api/settlement-automation/batches/{bid}/forward", {"advanceIds": [pk]})
            self.post(f"/api/md/settlement/batches/{bid}/bulk", {"itemIds": [item], "decision": "approved"}, self.md)
            self.post(f"/api/md/settlement/batches/{bid}/confirm", {"mode": "hr"}, self.md)
            self.post(f"/api/settlement-automation/batches/{bid}/finalize", {})
            pdf = SimpleUploadedFile("r.pdf", b"%PDF", content_type="application/pdf")
            xlsx = SimpleUploadedFile("r.xlsx", b"PK", content_type="application/vnd.ms-excel")
            with patch("api.email_service.send_email", side_effect=_sent):
                self.client.post(
                    f"/api/settlement-automation/batches/{bid}/send-auditor", {"pdf": pdf, "xlsx": xlsx}, **self.hr
                )
            r = self.post(f"/api/settlement-automation/batches/{bid}/auditor-done", {})
            self.assertEqual((r.status_code, r.json()["stage"]), (200, "accounts_send"), r.content)
        self.assertEqual(Advance.objects.get(pk=pk).amount, Decimal("7500.00"))
        r = self.client.get(f"/api/my/advances/{pk}", **_bearer({"role": "employee", "employeeId": self.a.id}))
        s = r.json()["amountStory"]
        self.assertEqual(
            (s["requested"], s["eligibleLimit"], s["beforeRounding"], s["afterRounding"], s["finalApproved"]),
            (7300.0, 7600.0, 7300.0, 7500.0, 7500.0),
        )
        self.assertEqual(
            (s["rounded"], s["cappedAtLimit"], s["roundingIsFinal"], s["reductionReason"]), (True, False, True, None)
        )
        self.assertIn("nearest ₹500 (₹250 and above rounds up", s["roundingNote"])
        self.assertIn("₹7,300 is rounded up to ₹7,500", s["roundingNote"])
        self.assertIn("₹200 more than you asked for", s["roundingNote"])
        self.assertEqual(_stages(s), ["requested", "rounding", "hr_review", "md_review", "final"])
        self.assertEqual(s["steps"][-1]["reason"], "Approved ₹7,500, rounded up from the ₹7,300 asked for.")
        self.assertEqual(s["difference"], 200.0)

    def test_the_rounding_texts(self):
        from .employee_transparency import _rounding

        adv = Advance(advance_type="general", status="pending")
        cases = {
            # asked, limit -> (after, capped, words)
            (7800, 7600): (7500, True, "above your eligible limit of ₹7,600"),
            (7800, 7900): (7500, False, "would go above your limit of ₹7,900, so it is rounded down to ₹7,500"),
            (7200, 9000): (7000, False, "₹7,200 is rounded down to ₹7,000"),
            (7500, 9000): (7500, False, "already a multiple of ₹500"),
            (240, 240): (0, False, "rounds to ₹0"),
        }
        for (asked, limit), (after, capped, words) in cases.items():
            r = _rounding(adv, None, Decimal(asked), Decimal(limit), True, False)
            self.assertEqual((r["after"], r["capped"]), (Decimal(after), capped), (asked, limit))
            self.assertIn(words, r["note"], (asked, limit))


# ═════════════════════════════════════════════════════════════════════════════
#  B. Casual Leave summary
# ═════════════════════════════════════════════════════════════════════════════

TODAY = date(2026, 11, 20)


class _ClBase(TestCase):
    def setUp(self):
        for target in (
            "api.clock.ist_today",
            "api.casual_leave_views.ist_today",
            "api.request_window.ist_today",
            "api.attendance_final.ist_today",
        ):
            p = patch(target, return_value=TODAY)
            p.start()
            self.addCleanup(p.stop)
        self.emp = Employee.objects.create(
            employee_code="CL1", first_name="Kavya", last_name="R", status="active", employment_type="staff",
            join_date="2020-01-01", salary_amount=Decimal("26000"),
        )  # fmt: skip
        self.me = _bearer({"role": "employee", "employeeId": self.emp.id})

    def policy(self, since: date, **fields):
        defaults = {
            "eligibility_basis": "months", "eligibility_value": 6, "allocation": "monthly",
            "monthly_allocation": Decimal("1"), "yearly_allocation": Decimal("12"), "carry_forward": True,
            "year_end_carry": False, "year_end_carry_max": None, "half_day_allowed": True,
        }  # fmt: skip
        CasualLeavePolicy.objects.update_or_create(pk=1, defaults={**defaults, **fields})
        ps = PayrollSettings.get()
        ps.cl_balance_since = since
        ps.save()

    def cl(self, d: date, status="approved", portion="full", emp=None):
        return CasualLeaveRequest.objects.create(
            employee=emp or self.emp, date=d, portion=portion, status=status, approval_trail=[]
        )

    def mine(self) -> dict:
        r = self.client.get("/api/casual-leaves/my-eligibility", **self.me)
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()

    def assert_same_as_the_balance(self, body: dict, emp=None):
        s, b = body["summary"], body["balance"]
        engine = cl_balance.balance(emp or self.emp, 2026, today=TODAY)
        self.assertEqual(b, engine)
        self.assertEqual(
            (s["maxUsableThisMonth"], s["remainingAfterPending"], s["utilized"], s["pending"], s["allocatedSoFar"]),
            (b["remaining"], b["remaining"], b["used"], b["pending"], b["total"]),
        )
        self.assertEqual((s["totalEligible"], s["asOf"]), (body["yearlyEntitlement"], b["asOf"]))
        self.assertEqual(s["maxUsableThisMonth"], body["remainingThisYear"])
        r = self.client.get("/api/casual-leaves/history?year=2026", **self.me)
        self.assertEqual(r.json()["summary"], s)


class ClSummaryTests(_ClBase):
    def test_monthly_with_carry_forward(self):
        self.policy(date(2026, 1, 1))
        self.cl(date(2026, 3, 10))
        self.cl(date(2026, 6, 5), portion="first_half")
        self.cl(date(2026, 11, 3))
        self.cl(date(2026, 11, 24), status="pending")
        self.cl(date(2026, 12, 4))  # approved ahead: December's own day holds it
        self.cl(date(2026, 8, 3), status="rejected")  # gives nothing back and takes nothing
        body = self.mine()
        s = body["summary"]
        self.assert_same_as_the_balance(body)
        self.assertEqual(
            (s["mode"], s["applicable"], s["tracked"], s["monthLabel"]), ("monthly_carry", True, True, "November 2026")
        )
        self.assertEqual(
            {k: s[k] for k in (
                "totalEligible", "allocatedSoFar", "carriedFromLastYear", "carriedForward", "allocatedThisMonth",
                "usedThisMonth", "pendingThisMonth", "utilized", "pending", "available", "maxUsableThisMonth",
                "remainingAfterApproved", "remainingAfterPending", "remainingForYear", "lapsed",
            )},
            {
                "totalEligible": 12, "allocatedSoFar": 11, "carriedFromLastYear": 0, "carriedForward": 8.5,
                "allocatedThisMonth": 1, "usedThisMonth": 1, "pendingThisMonth": 1, "utilized": 3.5, "pending": 1,
                "available": 7.5, "maxUsableThisMonth": 7.5, "remainingAfterApproved": 8.5,
                "remainingAfterPending": 7.5, "remainingForYear": 7.5, "lapsed": 0,
            },
        )  # fmt: skip
        self.assertEqual(len(s["monthRows"]), 11)
        march, june, november = s["monthRows"][2], s["monthRows"][5], s["monthRows"][10]
        self.assertEqual((march["carriedIn"], march["allocated"], march["used"], march["balance"]), (2, 1, 1, 2))
        self.assertEqual((june["used"], june["balance"]), (0.5, 4.5))
        self.assertEqual((november["carriedIn"], november["pending"], november["balance"]), (8.5, 1, 7.5))
        # a month's carry-in is the month before's balance
        for before, after in zip(s["monthRows"], s["monthRows"][1:]):
            self.assertEqual(after["carriedIn"], before["balance"])
        self.assertIn("unused days carry forward", s["policyText"].lower())
        # days the way both apps write them: 7½, not 7.5 (lead 2026-11-28)
        self.assertIn(
            "You have used 3½, 1 is waiting for approval. You can use up to 7½ days in November", s["personalText"]
        )

    def test_days_of_service_without_carry_forward(self):
        self.policy(date(2026, 1, 1), eligibility_basis="days", eligibility_value=90, carry_forward=False)
        newer = Employee.objects.create(
            employee_code="CL2", first_name="Arun", last_name="S", status="active", employment_type="staff",
            join_date="2026-07-01", salary_amount=Decimal("26000"),
        )  # fmt: skip
        self.me = _bearer({"role": "employee", "employeeId": newer.id})
        self.cl(date(2026, 10, 6), portion="second_half", emp=newer)
        self.cl(date(2026, 11, 25), status="pending", emp=newer)
        body = self.mine()
        s = body["summary"]
        self.assert_same_as_the_balance(body, emp=newer)
        self.assertEqual((s["mode"], s["startsOn"], s["carryForward"]), ("monthly", "2026-09-29", False))
        self.assertEqual(
            (s["totalEligible"], s["allocatedSoFar"], s["carriedForward"], s["available"], s["maxUsableThisMonth"]),
            (4, 3, 0, 0, 0),
        )
        self.assertEqual((s["remainingAfterApproved"], s["remainingForYear"], s["lapsed"]), (1, 1, 1.5))
        self.assertEqual(
            [(r["month"], r["allocated"], r["used"], r["pending"], r["balance"], r["lapsed"]) for r in s["monthRows"]],
            [("2026-09", 1, 0, 0, 1, 1), ("2026-10", 1, 0.5, 0, 0.5, 0.5), ("2026-11", 1, 0, 1, 0, 0)],
        )
        self.assertIn("90 days of service", s["policyText"])

    def test_not_tracked_yet_and_the_yearly_allocation(self):
        self.policy(date(2026, 1, 1), allocation="yearly")
        body = self.mine()
        s = body["summary"]
        self.assert_same_as_the_balance(body)
        self.assertEqual(
            (s["mode"], s["totalEligible"], s["carriedForward"], s["allocatedThisMonth"]), ("yearly", 12, 12, 0)
        )
        self.assertEqual(s["maxUsableThisMonth"], 12)
        # the year before the policy started: nothing tracked
        r = self.client.get("/api/casual-leaves/my-eligibility?year=2025", **self.me).json()["summary"]
        self.assertEqual((r["tracked"], r["totalEligible"], r["monthRows"]), (False, 0, []))


# ═════════════════════════════════════════════════════════════════════════════
#  C. Salary slip: the Casual Leave split
# ═════════════════════════════════════════════════════════════════════════════


class SlipCasualLeaveTests(TestCase):
    """February 2026: 24 working days, 24,000 a month = 1,000 a day; absent on the 3rd; Casual Leave on the 4th (full),
    the 5th (first half, worked the second half) and the 6th (second half, nothing else)."""

    def setUp(self):
        _holiday_dates_for_month.cache_clear()
        self.addCleanup(_holiday_dates_for_month.cache_clear)
        p = patch("api.attendance_final.ist_today", return_value=date(2026, 12, 31))
        p.start()
        self.addCleanup(p.stop)
        _configure(attendance_mode="simple", late_deduction_slabs=[], staff_pf_rules=[], staff_esi_rules=[])
        self.emp = _staff("CLS1", first="Divya", join_date="2020-01-01")
        self.me = _bearer({"role": "employee", "employeeId": self.emp.id})
        for d in WORKING:
            if d.day == 3:
                status, shifts = "absent", "0"
            elif d.day == 6:
                status, shifts = "half_shift", "0.50"
            else:
                status, shifts = "present", "1.00"
            AttendanceDayRecord.objects.create(
                employee=self.emp, date=d, status=status, shifts_earned=Decimal(shifts),
                is_half_shift=status == "half_shift", source="manual",
            )  # fmt: skip
        for day, portion in ((4, "full"), (5, "first_half"), (6, "second_half")):
            CasualLeaveRequest.objects.create(
                employee=self.emp, date=date(2026, 2, day), portion=portion, status="approved", approval_trail=[]
            )
        _generate_staff_payroll(self.emp, 2, 2026)
        self.slip = SalarySlip.objects.get(employee=self.emp, month=2, year=2026, week_number=None)

    def breakdown(self) -> dict:
        r = self.client.get(f"/api/my/salary-slips/{self.slip.id}/breakdown", **self.me)
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()

    def test_the_split_adds_up_to_the_stored_earned_salary(self):
        stored = SalarySlip.objects.get(pk=self.slip.pk)
        b = self.breakdown()
        c = b["casualLeave"]
        self.assertEqual(stored.gross_salary, Decimal("22500.00"))  # 22.5 paid days x 1,000
        self.assertEqual(
            {k: c[k] for k in (
                "applicable", "used", "daysUsed", "paidDays", "unpaidDays", "amountPaid", "dailyRate", "workedDays",
                "workedPay", "holidayDays", "holidayPay", "earnedPay", "paidDaysTotal", "companyDays", "lopDays",
                "lopDeduction", "monthlySalary", "fromStoredSlip",
            )},
            {
                "applicable": True, "used": True, "daysUsed": 2, "paidDays": 2, "unpaidDays": 0, "amountPaid": 2000.0,
                "dailyRate": 1000.0, "workedDays": 20.5, "workedPay": 20500.0, "holidayDays": 0, "holidayPay": 0.0,
                "earnedPay": 22500.0, "paidDaysTotal": 22.5, "companyDays": 24, "lopDays": 1.5,
                "lopDeduction": 1500.0, "monthlySalary": 24000.0, "fromStoredSlip": True,
            },
        )  # fmt: skip
        # no double count: Casual Leave pay is PART of the earned salary
        self.assertEqual(Decimal(str(c["workedPay"])) + Decimal(str(c["amountPaid"])) + Decimal(str(c["holidayPay"])),
                         stored.gross_salary)  # fmt: skip
        self.assertEqual(c["earnedPay"], b["earnedGross"])
        self.assertEqual(c["lopDeduction"], b["absentLoss"])
        self.assertEqual(c["earnedPay"] + c["lopDeduction"], c["monthlySalary"])
        self.assertEqual(c["workedDays"] + c["paidDays"] + c["holidayDays"], c["paidDaysTotal"])
        self.assertEqual(
            [(d["date"], d["portion"], d["days"], d["paidDays"]) for d in c["dates"]],
            [("2026-02-04", "full", 1, 1), ("2026-02-05", "half", 0.5, 0.5), ("2026-02-06", "half", 0.5, 0.5)],
        )
        self.assertIn("not an extra amount", c["note"])
        self.assertTrue(b["reconciles"])  # the waterfall is untouched

    def test_casual_leave_approved_after_the_slip_is_not_paid_on_it_and_payroll_is_not_run(self):
        CasualLeaveRequest.objects.create(
            employee=self.emp, date=date(2026, 2, 3), portion="full", status="approved", approval_trail=[]
        )
        before = SalarySlip.objects.get(pk=self.slip.pk)
        c = self.breakdown()["casualLeave"]
        self.assertEqual((c["daysUsed"], c["paidDays"], c["unpaidDays"], c["amountPaid"]), (3, 2, 1, 2000.0))
        self.assertIn("1 day of Casual Leave is not paid on this slip", c["note"])
        after = SalarySlip.objects.get(pk=self.slip.pk)
        self.assertEqual(
            (after.gross_salary, after.net_salary, after.breakdown_details),
            (before.gross_salary, before.net_salary, before.breakdown_details),
        )

    def test_the_slip_list_rows_carry_the_short_block(self):
        r = self.client.get("/api/my/salary-slips", **self.me)
        self.assertEqual(r.status_code, 200, r.content)
        row = next(s for s in r.json() if s["id"] == self.slip.id)
        self.assertEqual(
            row["casualLeave"],
            {
                "applicable": True,
                "used": True,
                "daysUsed": 2,
                "paidDays": 2,
                "amountPaid": 2000.0,
                "fromStoredSlip": True,
            },
        )
        self.assertIn("netSalary", row)  # the row itself is unchanged

    def test_an_older_slip_without_its_days_gives_the_days_only(self):
        old = SalarySlip.objects.create(
            employee=self.emp, month=1, year=2026, slip_number="SS/CLS1/2026/01", gross_salary=Decimal("20000"),
            total_deductions=Decimal("0"), net_salary=Decimal("20000"), working_days=26,
        )  # fmt: skip
        CasualLeaveRequest.objects.create(
            employee=self.emp, date=date(2026, 1, 12), portion="full", status="approved", approval_trail=[]
        )
        c = self.client.get(f"/api/my/salary-slips/{old.id}/breakdown", **self.me).json()["casualLeave"]
        self.assertEqual((c["used"], c["daysUsed"], c["fromStoredSlip"]), (True, 1, False))
        for key in ("paidDays", "amountPaid", "workedPay", "lopDeduction", "dailyRate"):
            self.assertIsNone(c[key], key)
        self.assertIn("does not record its days", c["note"])
        rows = {s["id"]: s for s in self.client.get("/api/my/salary-slips", **self.me).json()}
        self.assertEqual(rows[old.id]["casualLeave"]["amountPaid"], None)
        self.assertEqual(rows[self.slip.id]["casualLeave"]["amountPaid"], 2000.0)

    def test_a_production_slip_has_no_casual_leave(self):
        prod = Employee.objects.create(
            employee_code="PCL1", first_name="Mani", last_name="K", status="active", employment_type="production",
            salary_per_shift=Decimal("500"),
        )  # fmt: skip
        slip = SalarySlip.objects.create(
            employee=prod, month=2, year=2026, slip_number="PS/PCL1/1", period_start=date(2026, 2, 2),
            period_end=date(2026, 2, 8), gross_salary=Decimal("3000"), net_salary=Decimal("3000"),
        )  # fmt: skip
        r = self.client.get(
            f"/api/my/salary-slips/{slip.id}/breakdown", **_bearer({"role": "employee", "employeeId": prod.id})
        )
        c = r.json()["casualLeave"]
        self.assertEqual((c["applicable"], c["used"], c["amountPaid"]), (False, False, None))
