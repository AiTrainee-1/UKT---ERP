"""
Requests hub: the `contact` and `timeline` blocks on every item (owner brief 2026-12-02, request_timeline.py).

Every request kind the hub lists carries the employee's phone, their Department Head (name, phone, designation) and an
approval timeline: when it was submitted and by whom, every step of its pipeline in order (who decided, when, how long it
waited, the remark; who must act next while it waits), how long it has been waiting now and how long it took in all.
Old rows never get an invented time; a step the pipeline skipped says so; a step the kind never has is not_required.

Run via: python manage.py test api.tests_request_timeline
"""

from datetime import date, time, timedelta
from decimal import Decimal

from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from . import approval_workflow as approval
from . import request_timeline
from .models import (
    Advance,
    AttendanceOverrideRequest,
    BirthdayCompensationUse,
    DepartmentManager,
    Designation,
    EmployeeRequest,
    HolidayWorkClaim,
    LeaveRequest,
    ManagerDepartmentAssignment,
    MissingPunchRequest,
    OnDutyPunchVerification,
    OnDutySession,
    ResignationRequest,
    SettlementBatch,
    SettlementBatchItem,
)
from .tests_hr_requests import ALL_KINDS, HubFixture, _employee

TIMELINE_KEYS = {"status", "statusLabel", "submitted", "steps", "current", "totalSeconds", "totalText", "remarks"}
STEP_KEYS = {"key", "label", "state", "actor", "expected", "at", "waitedSeconds", "waitedText", "comment"}
HOUR = 3600
DAY = 86400


def _iso(value):
    return value.isoformat()


def _entry(role, decision, by, at, comment=None, **more):
    return {"role": role, "decision": decision, "by": by, "at": _iso(at), "comment": comment, **more}


class TimelineFixture(HubFixture):
    def setUp(self):
        super().setUp()
        self.asha.phone = " 98400 11111 "
        self.asha.save(update_fields=["phone"])
        self.lead = Designation.objects.create(title="RQ Cutting Head", department=self.cutting)
        self.boss = _employee("RQB", self.ho, self.cutting)
        self.boss.first_name, self.boss.last_name = "Bala", "Boss"
        self.boss.phone = "90000 22222"
        self.boss.designation = self.lead
        self.boss.save()
        self.manager = DepartmentManager.objects.create(employee=self.boss)
        ManagerDepartmentAssignment.objects.create(manager=self.manager, department=self.cutting)
        self.base = timezone.now() - timedelta(days=10)

    def submitted(self, obj, at=None):
        """Pin the request's submission time (created_at is auto_now_add)."""
        type(obj).objects.filter(pk=obj.pk).update(created_at=at or self.base)
        obj.refresh_from_db()
        return obj

    def item(self, kind, obj):
        """The hub row of one request, the way the page opens it (focus=<kind>-<id>)."""
        body = self.body(page=1, pageSize=5, focus=f"{kind}-{obj.id}")
        item = body["focusItem"]
        self.assertIsNotNone(item, f"{kind}-{obj.id} is not listed")
        return item

    def timeline(self, kind, obj):
        return self.item(kind, obj)["timeline"]

    def step(self, timeline, key):
        return next(s for s in timeline["steps"] if s["key"] == key)

    def at(self, hours):
        return self.base + timedelta(hours=hours)


class EveryKindTests(TimelineFixture):
    def test_every_kind_has_contact_and_timeline_on_the_list_the_page_and_the_focus_item(self):
        made = self.one_of_each()
        plain = self.body()["items"]
        paged = self.body(page=1, pageSize=50)["items"]
        for items in (plain, paged):
            self.assertEqual({i["kind"] for i in items}, set(ALL_KINDS))
            for item in items:
                kind = item["kind"]
                self.assertTrue({"employeePhone", "hod", "hodNote"} <= set(item["contact"]), kind)
                self.assertEqual(item["contact"]["employeePhone"], "98400 11111", kind)  # trimmed
                self.assertEqual(item["contact"]["hod"]["name"], "Bala Boss", kind)
                timeline = item["timeline"]
                self.assertTrue(TIMELINE_KEYS <= set(timeline), kind)
                self.assertEqual(timeline["status"], "pending", kind)
                self.assertTrue(timeline["submitted"]["at"].endswith("+05:30"), kind)
                self.assertIsNotNone(timeline["current"], kind)
                self.assertIsNone(timeline["totalSeconds"], kind)
                for step in timeline["steps"]:
                    self.assertTrue(STEP_KEYS <= set(step), (kind, step))
                # every kind reads Department Head -> HR (one of them may be not_required, or one shared step)
                roles = {r for s in timeline["steps"] for r in s["roles"]}
                self.assertTrue({"hod", "hr"} <= roles, (kind, timeline["steps"]))
        focus = self.item("advance", made["advance"])
        self.assertEqual(focus["contact"]["hod"]["phone"], "90000 22222")

    def test_the_existing_keys_are_untouched(self):
        self.one_of_each()
        for item in self.body()["items"]:
            for key in ("key", "kind", "id", "employee", "status", "approval", "submittedAt", "decided", "extra"):
                self.assertIn(key, item)


class ContactTests(TimelineFixture):
    def test_the_employee_and_their_department_head(self):
        leave = LeaveRequest.objects.create(employee=self.asha, start_date="2026-10-12", end_date="2026-10-12")
        contact = self.item("leave", leave)["contact"]
        self.assertEqual(contact["employeePhone"], "98400 11111")
        self.assertEqual(
            contact["hod"],
            {
                "id": self.boss.id,
                "code": "RQB",
                "managerId": self.manager.id,
                "name": "Bala Boss",
                "phone": "90000 22222",
                "designation": "RQ Cutting Head",
            },
        )
        self.assertIsNone(contact["hodNote"])

    def test_no_department_head_and_a_head_of_their_own(self):
        theirs = LeaveRequest.objects.create(employee=self.ravi, start_date="2026-10-12", end_date="2026-10-12")
        contact = self.item("leave", theirs)["contact"]
        self.assertIsNone(contact["hod"])
        self.assertIsNone(contact["employeePhone"])
        self.assertEqual(contact["hodNote"], request_timeline.NO_HOD_NOTE)
        own = LeaveRequest.objects.create(employee=self.boss, start_date="2026-10-12", end_date="2026-10-12")
        item = self.item("leave", own)
        self.assertIsNone(item["contact"]["hod"])
        self.assertEqual(item["contact"]["hodNote"], request_timeline.SELF_HOD_NOTE)
        # "Department Head or HR": HR is who acts then
        self.assertEqual(item["timeline"]["current"]["expected"], {"name": "HR", "phone": None, "role": "hr"})

    def test_an_individual_assignment_wins_like_the_approval_engine(self):
        from .models import ManagerEmployeeAssignment

        other_boss = _employee("RQB2", self.ho, None)
        other = DepartmentManager.objects.create(employee=other_boss)
        ManagerEmployeeAssignment.objects.create(manager=other, employee=self.asha)
        leave = LeaveRequest.objects.create(employee=self.asha, start_date="2026-10-12", end_date="2026-10-12")
        self.assertEqual(self.item("leave", leave)["contact"]["hod"]["id"], other_boss.id)


class PendingTests(TimelineFixture):
    def test_pending_at_the_department_head(self):
        mp = MissingPunchRequest.objects.create(
            employee=self.asha,
            date=date(2026, 10, 9),
            punch_time=time(9, 5),
            punch_type="IN",
            reason="forgot",
            status="pending_hod",
            approval_trail=[],
        )
        self.submitted(mp, timezone.now() - timedelta(days=3, hours=2))
        t = self.timeline("missing_punch", mp)
        self.assertEqual(t["status"], "pending")
        self.assertEqual(t["statusLabel"], "Waiting for the Department Head")
        self.assertEqual(t["submitted"]["by"], {"name": "RQ1 Hub", "role": "employee"})
        self.assertEqual([(s["key"], s["state"]) for s in t["steps"]], [("hod", "pending"), ("hr", "waiting")])
        hod = self.step(t, "hod")
        self.assertEqual(hod["expected"], {"name": "Bala Boss", "phone": "90000 22222", "role": "hod"})
        self.assertIsNone(hod["actor"])
        self.assertEqual(self.step(t, "hr")["expected"]["name"], "HR")  # who comes next
        current = t["current"]
        self.assertEqual((current["stepKey"], current["label"]), ("hod", "Waiting for the Department Head"))
        self.assertEqual(current["expected"]["name"], "Bala Boss")
        self.assertEqual(current["pendingDays"], 3)
        self.assertEqual(current["pendingText"], "3 days 2 h")
        self.assertEqual(current["since"], t["submitted"]["at"])
        self.assertEqual(current["openSeconds"], current["pendingSeconds"])
        self.assertEqual(hod["waitedSeconds"], current["pendingSeconds"])
        self.assertIsNone(t["totalSeconds"])
        self.assertIsNone(t["totalText"])

    def test_pending_at_hr_counts_from_the_department_heads_approval(self):
        hod_at = timezone.now() - timedelta(hours=5)
        mp = MissingPunchRequest.objects.create(
            employee=self.asha,
            date=date(2026, 10, 9),
            punch_time=time(9, 5),
            punch_type="IN",
            reason="forgot",
            status="pending_hr",
            approval_trail=[_entry("hod", "approved", "Bala Boss", hod_at, "ok from me")],
        )
        self.submitted(mp, hod_at - timedelta(days=1))
        t = self.timeline("missing_punch", mp)
        self.assertEqual(t["statusLabel"], "Waiting for HR")
        hod, hr = self.step(t, "hod"), self.step(t, "hr")
        self.assertEqual((hod["state"], hod["actor"]), ("approved", {"name": "Bala Boss", "role": "hod"}))
        self.assertEqual(hod["waitedSeconds"], DAY)
        self.assertEqual(hod["waitedText"], "1 day")
        self.assertEqual(hod["comment"], "ok from me")
        self.assertTrue(hod["at"].endswith("+05:30"))
        self.assertEqual(hr["state"], "pending")
        self.assertEqual(hr["expected"], {"name": "HR", "phone": None, "role": "hr"})
        current = t["current"]
        self.assertEqual(current["stepKey"], "hr")
        self.assertEqual(current["since"], hod["at"])
        self.assertEqual(current["pendingText"], "5 h")
        self.assertEqual(current["openDays"], 1)  # the whole wait since it was submitted
        self.assertEqual(t["remarks"], "ok from me")

    def test_either_role_step_names_both_and_a_switched_off_head(self):
        leave = LeaveRequest.objects.create(employee=self.asha, start_date="2026-10-12", end_date="2026-10-12")
        t = self.timeline("leave", leave)
        self.assertEqual(t["statusLabel"], "Waiting for the Department Head or HR")
        step = self.step(t, "hod_or_hr")
        self.assertEqual(step["label"], "Department Head or HR")
        self.assertEqual(step["expected"], {"name": "Bala Boss or HR", "phone": "90000 22222", "role": "hod_or_hr"})
        self.assertIsNone(step["comment"])
        DepartmentManager.objects.filter(pk=self.manager.pk).update(can_approve_leaves=False)
        step = self.step(self.timeline("leave", leave), "hod_or_hr")
        self.assertIn("can approve leaves", step["comment"])

    def test_an_optional_department_head_step_says_hr_need_not_wait(self):
        session = OnDutySession.objects.create(
            employee=self.asha, destination="Court", branch=self.ho, status="pending_hod", approval_trail=[]
        )
        hod = self.step(self.timeline("on_duty", session), "hod")
        self.assertEqual(hod["state"], "pending")
        self.assertIn("HR can decide without waiting", hod["comment"])

    def test_a_ticket_in_review_and_an_advance_in_the_settlement_workflow(self):
        ticket = EmployeeRequest.objects.create(
            employee=self.asha,
            request_type="general",
            subject="Letter",
            description="Need a letter",
            status="in_review",
        )
        t = self.timeline("request", ticket)
        self.assertEqual(t["statusLabel"], "Waiting for HR · In review")
        self.assertEqual([(s["key"], s["state"]) for s in t["steps"]], [("hod", "not_required"), ("hr", "pending")])

        adv = Advance.objects.create(employee=self.asha, advance_type="general", amount=5000, outstanding=5000)
        batch = SettlementBatch.objects.create(month=11, year=2026, number=2, stage=SettlementBatch.STAGE_MD_REVIEW)
        SettlementBatchItem.objects.create(batch=batch, advance=adv)
        t = self.timeline("advance", adv)
        self.assertEqual(t["current"]["label"], "In the settlement workflow · MD Review & Approval")
        self.assertEqual(t["current"]["expected"]["role"], "md")
        self.assertIn("Nov 2026 settlement workflow (batch 2)", self.step(t, "hr")["comment"])


class FinishedTests(TimelineFixture):
    def test_approved_by_both_with_the_delay_of_each_step_and_the_total(self):
        use = BirthdayCompensationUse.objects.create(
            employee=self.asha,
            birthday=date(2026, 10, 2),
            use_date=date(2026, 10, 7),
            portion="first_half",
            days=Decimal("0.50"),
            status="approved",
            raised_by_role="employee",
            approval_trail=[
                _entry("hod", "approved", "Bala Boss", self.at(2), "fine"),
                _entry("hr", "approved", "Meena HR", self.at(5), "applied"),
            ],
        )
        self.submitted(use)
        t = self.timeline("birthday_compensation", use)
        self.assertEqual((t["status"], t["statusLabel"]), ("approved", "Approved"))
        self.assertEqual(t["submitted"]["by"]["role"], "employee")
        hod, hr = self.step(t, "hod"), self.step(t, "hr")
        self.assertEqual((hod["state"], hod["waitedSeconds"], hod["waitedText"]), ("approved", 2 * HOUR, "2 h"))
        self.assertEqual((hr["state"], hr["waitedSeconds"], hr["waitedText"]), ("approved", 3 * HOUR, "3 h"))
        self.assertEqual(hr["actor"], {"name": "Meena HR", "role": "hr"})
        self.assertIsNone(hr["expected"])
        self.assertIsNone(t["current"])
        self.assertEqual((t["totalSeconds"], t["totalText"]), (5 * HOUR, "5 h"))
        self.assertEqual(t["finishedAt"], hr["at"])
        self.assertEqual(t["remarks"], "applied")

    def test_rejected_by_the_department_head_with_the_remark(self):
        claim = HolidayWorkClaim.objects.create(
            employee=self.asha,
            kind="use_balance",
            work_date=date(2026, 10, 15),
            shifts=Decimal("0.50"),
            hr_step=True,
            status="rejected",
            reviewed_by="Bala Boss",
            approval_trail=[_entry("hod", "rejected", "Bala Boss", self.at(26), "Not this week")],
        )
        self.submitted(claim)
        t = self.timeline("compensation_placement", claim)
        self.assertEqual((t["status"], t["statusLabel"]), ("rejected", "Rejected by the Department Head"))
        self.assertEqual(t["submitted"]["by"], {"name": "HR", "role": "hr"})
        hod, hr = self.step(t, "hod"), self.step(t, "hr")
        self.assertEqual((hod["state"], hod["comment"], hod["waitedText"]), ("rejected", "Not this week", "1 day 2 h"))
        self.assertEqual(hr["state"], "skipped")
        self.assertEqual(hr["comment"], "Not reached: rejected by the Department Head first.")
        self.assertIsNone(hr["expected"])
        self.assertEqual(t["remarks"], "Not this week")
        self.assertEqual(t["totalSeconds"], 26 * HOUR)

    def test_hr_decided_directly_the_department_head_was_skipped(self):
        session = OnDutySession.objects.create(
            employee=self.asha,
            destination="Court",
            branch=self.ho,
            status="completed",
            hr_reviewed_by="Meena HR",
            hr_reviewed_at=self.at(1),
            approval_trail=[_entry("hr", "approved", "Meena HR", self.at(1), skipped=["hod"])],
        )
        self.submitted(session)
        t = self.timeline("on_duty", session)
        self.assertEqual(t["status"], "approved")
        hod, hr = self.step(t, "hod"), self.step(t, "hr")
        self.assertEqual((hod["state"], hod["comment"]), ("skipped", "Skipped: HR decided directly."))
        self.assertIsNone(hod["waitedSeconds"])
        self.assertEqual((hr["state"], hr["waitedSeconds"]), ("approved", HOUR))  # from the submission

    def test_hr_assigning_a_claim_is_a_step_of_its_own(self):
        claim = HolidayWorkClaim.objects.create(
            employee=self.asha,
            kind="ot_allowance",
            work_date=date(2026, 10, 15),
            shifts=Decimal("0"),
            minutes=30,
            status="approved",
            requested_by="Meena HR",
            reviewed_by="Meena HR",
            approval_trail=[
                _entry("hr", "approved", "Meena HR", self.at(0), "Assigned by HR Meena HR", skipped=["hod"])
            ],
        )
        self.submitted(claim)
        t = self.timeline("holiday_work", claim)
        self.assertEqual([(s["key"], s["state"]) for s in t["steps"]], [("hod", "skipped"), ("hr", "approved")])
        self.assertEqual(self.step(t, "hod")["comment"], "Skipped: HR decided directly.")
        self.assertEqual(self.step(t, "hr")["actor"], {"name": "Meena HR", "role": "hr"})
        self.assertEqual(t["totalText"], "under a minute")

    def test_steps_a_kind_never_has_are_not_required(self):
        claim = HolidayWorkClaim.objects.create(
            employee=self.asha, work_date=date(2026, 10, 4), shifts=Decimal("1"), approval_trail=[]
        )
        t = self.timeline("holiday_work", claim)
        self.assertEqual([(s["key"], s["state"]) for s in t["steps"]], [("hod", "pending"), ("hr", "not_required")])
        self.assertIsNone(self.step(t, "hr")["expected"])
        adv = Advance.objects.create(
            employee=self.asha,
            advance_type="general",
            amount=5000,
            outstanding=5000,
            status="approved",
            approved_by="Meena HR",
            approved_at=self.at(3),
            decided_at=self.at(3),
        )
        self.submitted(adv)
        t = self.timeline("advance", adv)
        self.assertEqual([(s["key"], s["state"]) for s in t["steps"]], [("hod", "not_required"), ("hr", "approved")])
        self.assertEqual(t["submitted"]["by"], {"name": "HR", "role": "hr"})
        self.assertEqual((self.step(t, "hr")["waitedText"], t["totalText"]), ("3 h", "3 h"))

    def test_a_voided_on_duty_punch_is_cancelled(self):
        session = OnDutySession.objects.create(
            employee=self.asha, destination="Court", branch=self.ho, status="rejected", approval_trail=[]
        )
        punch = OnDutyPunchVerification.objects.create(
            session=session,
            employee=self.asha,
            punch_date=date(2026, 10, 9),
            punch_time=time(10, 0),
            punch_type="IN",
            punch_number=1,
            latitude=11.1,
            longitude=77.3,
            status="rejected",
            hr_reviewed_by="Meena HR",
            hr_reviewed_at=self.at(4),
            hr_review_comment="Voided automatically -the On-Duty request was rejected by HR.",
        )
        self.submitted(punch)
        t = self.timeline("on_duty_punch", punch)
        self.assertEqual(t["status"], "cancelled")
        self.assertEqual(self.step(t, "hr")["state"], "rejected")
        self.assertEqual(t["totalSeconds"], 4 * HOUR)

    def test_automatic_rejection_and_an_expired_claim(self):
        leave = LeaveRequest.objects.create(
            employee=self.asha,
            start_date="2026-10-12",
            end_date="2026-10-12",
            status="rejected",
            approval_trail=[
                _entry("hr", "rejected", "Automatic rejection", self.at(24 * 45), "No decision", auto=True)
            ],
        )
        self.submitted(leave)
        t = self.timeline("leave", leave)
        self.assertEqual(t["statusLabel"], "Rejected automatically")
        self.assertEqual(self.step(t, "hod_or_hr")["actor"], {"name": "Automatic rejection", "role": "system"})
        self.assertEqual(t["totalText"], "45 days")

        claim = HolidayWorkClaim.objects.create(
            employee=self.asha,
            kind="use_balance",
            work_date=date(2026, 10, 15),
            shifts=Decimal("0.50"),
            hr_step=True,
            status="rejected",
            reviewed_by="System (compensation expiry)",
            approval_trail=[_entry("system", "rejected", "System (compensation expiry)", self.at(48), "Window ended")],
        )
        self.submitted(claim)
        t = self.timeline("compensation_placement", claim)
        self.assertEqual(t["status"], "expired")
        self.assertEqual(
            [(s["key"], s["state"]) for s in t["steps"]],
            [("hod", "skipped"), ("hr", "skipped"), ("system", "rejected")],
        )
        self.assertEqual(self.step(t, "hod")["comment"], "Not reached: the request expired first.")
        self.assertEqual(t["totalSeconds"], 48 * HOUR)
        self.assertEqual(t["remarks"], "Window ended")

    def test_a_withdrawn_resignation_and_one_waiting_for_management(self):
        withdrawn = ResignationRequest.objects.create(
            employee=self.asha,
            reason="moving",
            status="rejected",
            rejected_by="withdrawn",
            withdrawn_at=self.at(10),
            withdrawal_comment="Changed my mind",
            approval_trail=[],
        )
        self.submitted(withdrawn)
        t = self.timeline("resignation", withdrawn)
        self.assertEqual((t["status"], t["statusLabel"]), ("withdrawn", "Withdrawn"))
        self.assertEqual(t["remarks"], "Changed my mind")
        self.assertEqual(t["totalSeconds"], 10 * HOUR)
        self.assertEqual(self.step(t, "hod")["comment"], "Not reached: the request was withdrawn first.")

        accepted = ResignationRequest.objects.create(
            employee=self.asha,
            reason="moving",
            status="approved",
            md_status="pending",
            approval_trail=[
                _entry("hod", "approved", "Bala Boss", self.at(1)),
                _entry("hr", "approved", "Meena HR", self.at(3)),
            ],
        )
        self.submitted(accepted)
        t = self.timeline("resignation", accepted)
        self.assertEqual((t["status"], t["statusLabel"]), ("pending", "Waiting for management"))
        self.assertEqual(
            [(s["key"], s["state"]) for s in t["steps"]], [("hod", "approved"), ("hr", "approved"), ("md", "pending")]
        )
        self.assertEqual(t["current"]["since"], self.step(t, "hr")["at"])


class OlderRowTests(TimelineFixture):
    """Rows decided before the approval trail existed: the table's own columns, and never an invented time."""

    def test_an_old_leave_has_who_but_no_time(self):
        leave = LeaveRequest.objects.create(
            employee=self.asha,
            start_date="2026-10-12",
            end_date="2026-10-12",
            status="approved",
            approved_by="Meena HR",
            approver_role="hr",
            approval_trail=None,
        )
        t = self.timeline("leave", leave)
        step = self.step(t, "hod_or_hr")
        self.assertEqual(step["state"], "approved")
        self.assertEqual(step["actor"], {"name": "Meena HR", "role": "hr"})
        self.assertIsNone(step["at"])
        self.assertIsNone(step["waitedSeconds"])
        self.assertIsNone(t["totalSeconds"])
        self.assertIsNone(t["finishedAt"])

    def test_an_old_correction_fills_the_final_step_from_its_columns(self):
        corr = AttendanceOverrideRequest.objects.create(
            employee=self.asha,
            date=date(2026, 10, 8),
            requested_values={"status": "present"},
            previous_values={"status": "absent"},
            status="approved",
            reviewed_by="Meena HR",
            reviewed_at=self.at(6),
            approval_trail=None,
        )
        self.submitted(corr)
        t = self.timeline("attendance_correction", corr)
        hod, hr = self.step(t, "hod"), self.step(t, "hr")
        self.assertEqual((hod["state"], hod["comment"]), ("skipped", request_timeline.NOT_RECORDED))
        self.assertEqual((hr["state"], hr["actor"]["name"], hr["waitedSeconds"]), ("approved", "Meena HR", 6 * HOUR))
        self.assertEqual(t["totalSeconds"], 6 * HOUR)

    def test_an_old_pending_hr_missing_punch_has_no_invented_hod_time(self):
        mp = MissingPunchRequest.objects.create(
            employee=self.asha,
            date=date(2026, 10, 9),
            punch_time=time(9, 5),
            punch_type="IN",
            reason="forgot",
            status="pending_hr",
            approval_trail=None,
        )
        t = self.timeline("missing_punch", mp)
        hod = self.step(t, "hod")
        self.assertEqual(hod["state"], "approved")
        self.assertIsNone(hod["at"])
        self.assertEqual(hod["actor"], {"name": None, "role": "hod"})  # who approved was never recorded
        self.assertIsNone(t["current"]["since"])
        self.assertIsNone(t["current"]["pendingSeconds"])
        self.assertIsNotNone(t["current"]["openSeconds"])

    def test_an_old_rejected_on_duty_shows_the_rejection(self):
        session = OnDutySession.objects.create(
            employee=self.asha,
            destination="Court",
            branch=self.ho,
            status="rejected",
            hr_reviewed_by="Meena HR",
            hr_reviewed_at=self.at(2),
            hr_review_comment="Not approved",
            approval_trail=None,
        )
        self.submitted(session)
        t = self.timeline("on_duty", session)
        self.assertEqual(t["statusLabel"], "Rejected by HR")
        hr = self.step(t, "hr")
        self.assertEqual((hr["state"], hr["comment"], hr["waitedSeconds"]), ("rejected", "Not approved", 2 * HOUR))
        self.assertEqual(self.step(t, "hod")["state"], "skipped")

    def test_an_old_rejected_resignation_has_no_invented_time(self):
        res = ResignationRequest.objects.create(
            employee=self.asha, reason="moving", status="rejected", rejected_by="hr", hr_comment="Please stay"
        )
        t = self.timeline("resignation", res)
        hr = self.step(t, "hr")
        self.assertEqual((hr["state"], hr["comment"], hr["at"]), ("rejected", "Please stay", None))
        self.assertIsNone(t["totalSeconds"])
        self.assertEqual(t["statusLabel"], "Rejected by HR")


class DurationTextTests(TimelineFixture):
    def test_duration_text(self):
        text = request_timeline.duration_text
        self.assertEqual(text(DAY + 3 * HOUR + 59), "1 day 3 h")
        self.assertEqual(text(2 * DAY), "2 days")
        self.assertEqual(text(5 * HOUR), "5 h")
        self.assertEqual(text(2 * HOUR + 40 * 60), "2 h 40 min")
        self.assertEqual(text(45 * 60), "45 min")
        self.assertEqual(text(20), "under a minute")
        self.assertIsNone(text(None))


class QueryCountTests(TimelineFixture):
    def _rows(self, n: int, tag: str):
        objs = []
        for i in range(n):
            emp = _employee(f"QC{tag}{i}", self.ho, self.cutting)
            objs.append(LeaveRequest.objects.create(employee=emp, start_date="2026-10-12", end_date="2026-10-12"))
            objs.append(Advance.objects.create(employee=emp, advance_type="general", amount=100, outstanding=100))
        rows = []
        for obj in objs:
            obj = type(obj).objects.select_related("employee").get(pk=obj.pk)
            key = "leave" if isinstance(obj, LeaveRequest) else "advance"
            rows.append((key, obj, {"status": "pending", "approval": approval.progress(key, obj)}))
        return rows

    def test_the_blocks_cost_a_fixed_number_of_queries(self):
        small, big = self._rows(2, "a"), self._rows(8, "b")
        with CaptureQueriesContext(connection) as few:
            request_timeline.attach(small)
        with CaptureQueriesContext(connection) as many:
            request_timeline.attach(big)
        self.assertEqual(len(few), len(many))
        self.assertLessEqual(len(many), 6)
        self.assertTrue(all("timeline" in item and "contact" in item for _k, _o, item in big))

    def test_the_list_does_not_grow_with_the_rows(self):
        for i in range(3):
            LeaveRequest.objects.create(
                employee=_employee(f"QL{i}", self.ho, self.cutting), start_date="2026-10-12", end_date="2026-10-12"
            )
        self.body(page=1, pageSize=50, kind="leave")  # the caches every first call fills (approval configs ...)
        with CaptureQueriesContext(connection) as few:
            self.body(page=1, pageSize=50, kind="leave")
        for i in range(3, 12):
            LeaveRequest.objects.create(
                employee=_employee(f"QL{i}", self.ho, self.cutting), start_date="2026-10-12", end_date="2026-10-12"
            )
        with CaptureQueriesContext(connection) as many:
            body = self.body(page=1, pageSize=50, kind="leave")
        self.assertEqual(len(body["items"]), 12)
        self.assertEqual(len(few), len(many))
