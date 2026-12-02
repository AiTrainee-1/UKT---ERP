"""
Compensation request details everywhere (2026-12-02): the one `compDetail` block (compensation_detail.py) of every
compensation request kind, and every endpoint that carries it.

Builds on the claim fixtures of tests_compensation_claims (ClaimsBase: TODAY Wed 14 Oct 2026, Asha CL1 in Cutting under the
Department Head CLB, punches 09:00 / 17:00 on Sun 11 Oct, Gandhi Jayanti declared on Fri 2 Oct, a Type 2 OT record on
Mon 12 Oct and a Type 1 one on Tue 13 Oct). Claims are made with the ORM (the claim rules are tests_compensation_claims'
business): here only what the block says about them, where it appears and what it costs.

Run via: DB_NAME=uktex_compdetail python manage.py test api.tests_compensation_detail
"""

from __future__ import annotations

import json
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from unittest import mock

from django.db import connection
from django.test.utils import CaptureQueriesContext

from . import comp_expiry
from . import compensation_claims as claims
from . import compensation_detail as cd
from .models import (
    AttendanceDayRecord,
    AttendanceLog,
    BirthdayCompensationUse,
    CompensationConfig,
    CompensationLedger,
    Employee,
    EmployeeShiftAssignment,
    HolidayWorkClaim,
    LeaveRequest,
    OnDutyOvertimePunch,
    OnDutyPunchVerification,
    OnDutySession,
    OvertimeRecord,
    ShiftTemplate,
)
from .tests_compensation_claims import (
    BIRTHDAY,
    HOLIDAY,
    OT_ALLOW_DAY,
    OT_SHIFT_DAY,
    SUNDAY,
    TODAY,
    USE_DAY,
    ClaimsBase,
)
from .tests_md_hod_approvals import URL as MD_URL
from .tests_md_hod_approvals import Base as MdBase

UTC_AT = "2026-10-14T05:00:00+00:00"  # 10:30 in India
IST_AT = "2026-10-14T10:30:00+05:30"
DETAIL_KEYS = {
    "type",
    "typeLabel",
    "earned",
    "requested",
    "submittedAt",
    "submittedBy",
    "raisedByRole",
    "reason",
    "why",
    "value",
    "evidence",
    "status",
    "statusLabel",
    "stage",
    "trail",
    "decidedAt",
    "remarks",
    "expiresOn",
    # the claim deadline and the usable days (2026-12-02)
    "claimBy",
    "usableFrom",
    "usableUntil",
    "expiryLabel",
}


class DetailBase(ClaimsBase):
    def setUp(self):
        super().setUp()
        patch = mock.patch("api.compensation_detail.ist_today", return_value=TODAY)
        patch.start()
        self.addCleanup(patch.stop)
        # the owner's claim deadline (comp_window, 2026-12-02): request until the 8th of the next month, use it on a day
        # of the earned month
        CompensationConfig.objects.filter(pk=1).update(
            expiry_enabled=True,
            expiry_validity="month",
            expiry_claim_until_day=8,
            expiry_carry_enabled=False,
            expiry_applies_from=None,
        )
        self.shift = ShiftTemplate.objects.create(name="General", start_time=time(9, 0), end_time=time(18, 0))
        EmployeeShiftAssignment.objects.create(employee=self.asha, shift=self.shift, effective_from=date(2026, 1, 1))

    def claim(self, **kw) -> HolidayWorkClaim:
        fields = {
            "employee": self.asha,
            "kind": HolidayWorkClaim.KIND_HOLIDAY_WORK,
            "work_date": SUNDAY,
            "shifts": Decimal("1.00"),
            "status": HolidayWorkClaim.STATUS_PENDING,
            "raised_by_role": HolidayWorkClaim.RAISED_BY_EMPLOYEE,
            "requested_by": "CL1 Cl",
            "approval_trail": [],
        }
        fields.update(kw)
        return HolidayWorkClaim.objects.create(**fields)

    def use(self, **kw) -> BirthdayCompensationUse:
        fields = {
            "employee": self.asha,
            "birthday": BIRTHDAY,
            "use_date": USE_DAY,
            "portion": "full",
            "days": Decimal("1.00"),
            "raised_by_role": "employee",
            "requested_by": "CL1 Cl",
            "reason": "Family function",
            "approval_trail": [],
        }
        fields.update(kw)
        return BirthdayCompensationUse.objects.create(**fields)

    def detail(self, obj) -> dict:
        if isinstance(obj, HolidayWorkClaim):
            out = cd.claim_detail(claims.claim_queryset().get(pk=obj.pk))
        else:
            out = cd.use_detail(BirthdayCompensationUse.objects.select_related("employee").get(pk=obj.pk))
        self.assertIsNotNone(out)
        self.assertEqual(set(out), DETAIL_KEYS)
        return out

    def day_record(self, emp, day, **kw) -> AttendanceDayRecord:
        fields = {"status": "present", "shifts_earned": Decimal("1.00"), "first_punch": time(9, 0)}
        fields.update(kw)
        return AttendanceDayRecord.objects.create(employee=emp, date=day, **fields)


# ═════════════════════════════ the block, kind by kind ═════════════════════════════


class EveryKindTests(DetailBase):
    def test_sunday_work(self):
        d = self.detail(self.claim(reason="Dispatch"))
        self.assertEqual((d["type"], d["typeLabel"]), ("sunday_work", "Sunday work"))
        self.assertEqual(d["earned"], {"date": "2026-10-11", "label": "Worked on Sun 11 Oct 2026"})
        self.assertIsNone(d["requested"])
        self.assertEqual(d["why"], "Punched 09:00-17:00 on a Sunday")
        self.assertEqual(d["value"], {"shifts": 1.0, "minutes": None, "text": "1.00 shift"})
        self.assertEqual((d["reason"], d["raisedByRole"]), ("Dispatch", "employee"))
        self.assertEqual(d["submittedBy"], {"name": "CL1 Cl", "role": "employee"})
        self.assertTrue(d["submittedAt"].endswith("+05:30"))
        self.assertEqual((d["status"], d["stage"]), ("pending", "Waiting for the Department Head"))
        self.assertEqual(d["statusLabel"], "Waiting for the Department Head")
        self.assertEqual([e["action"] for e in d["trail"]], ["submitted"])
        self.assertEqual((d["decidedAt"], d["remarks"]), (None, None))
        self.assertEqual(
            {k: d[k] for k in ("expiresOn", "claimBy", "usableFrom", "usableUntil", "expiryLabel")},
            {
                "expiresOn": "2026-11-08",
                "claimBy": "2026-11-08",
                "usableFrom": "2026-10-01",
                "usableUntil": "2026-10-31",
                "expiryLabel": "Claim by 8 Nov (for an October day)",
            },
        )
        day = d["evidence"]["earnedDay"]
        self.assertEqual(day["shift"], {"name": "General", "start": "09:00", "end": "18:00"})
        self.assertEqual((day["firstPunch"], day["lastPunch"]), ("09:00", "17:00"))
        self.assertEqual(
            day["punches"],
            [
                {"time": "09:00", "type": "in", "source": "biometric", "sourceLabel": "Biometric", "counted": True},
                {"time": "17:00", "type": "out", "source": "biometric", "sourceLabel": "Biometric", "counted": True},
            ],
        )
        # no day worked out yet: said so, never guessed
        self.assertEqual((day["status"], day["statusLabel"]), (None, "Not worked out yet"))
        self.assertIsNone(d["evidence"]["requestedDay"])

    def test_holiday_work_on_a_declared_holiday(self):
        AttendanceLog.objects.create(
            employee=self.asha, date=HOLIDAY, punch_time=time(8, 55), punch_type="IN", source="geo:auto"
        )
        AttendanceLog.objects.create(
            employee=self.asha, date=HOLIDAY, punch_time=time(17, 30), punch_type="OUT", source="biometric"
        )
        self.day_record(self.asha, HOLIDAY, first_punch=time(8, 55), last_punch=time(17, 30))
        d = self.detail(self.claim(work_date=HOLIDAY))
        self.assertEqual((d["type"], d["typeLabel"]), ("holiday_work", "Holiday work"))
        self.assertEqual(d["why"], "Punched 08:55-17:30 on a holiday (Gandhi Jayanti)")
        day = d["evidence"]["earnedDay"]
        self.assertEqual((day["status"], day["statusLabel"]), ("present", "Present"))
        self.assertEqual([p["sourceLabel"] for p in day["punches"]], ["Geo Punch", "Biometric"])

    def test_ot_allowance_placed_on_a_chosen_date(self):
        c = self.claim(
            kind=HolidayWorkClaim.KIND_OT_ALLOWANCE,
            work_date=OT_ALLOW_DAY,
            overtime_record=self.allow_rec,
            minutes=30,
            shifts=Decimal("0.00"),
            use_date=USE_DAY,
        )
        d = self.detail(c)
        self.assertEqual((d["type"], d["typeLabel"]), ("ot_allowance", "OT allowance (Type 1)"))
        self.assertEqual(d["earned"], {"date": "2026-10-13", "label": "OT on Tue 13 Oct 2026"})
        self.assertEqual(
            d["requested"], {"date": "2026-10-20", "label": "Tue 20 Oct 2026", "portion": None, "shifts": None}
        )
        self.assertEqual(d["why"], "Worked 1 h past the shift end 18:00 (last punch 19:00)")
        self.assertEqual(d["value"], {"shifts": None, "minutes": 30, "text": "30 min late-in allowance"})
        self.assertEqual(d["evidence"]["earnedDay"]["extraMinutes"], 60)
        future = d["evidence"]["requestedDay"]
        self.assertEqual(
            (future["status"], future["statusLabel"], future["note"]), ("future", "Still to come", "Still to come")
        )
        self.assertEqual((future["punches"], future["isLate"], future["earns"]), ([], None, None))

    def test_an_older_allowance_applies_on_the_next_working_day(self):
        # OT on Thu 1 Oct: Fri 2 Oct is Gandhi Jayanti, so the allowance applies on Sat 3 Oct
        rec = OvertimeRecord.objects.create(
            employee=self.asha,
            date=date(2026, 10, 1),
            shift_end_time=time(18, 0),
            last_punch_out=time(20, 40),
            ot_minutes=160,
            ot_type=OvertimeRecord.OT_TYPE_ALLOWANCE,
            status=OvertimeRecord.STATUS_AUTO,
            allowance_minutes=30,
        )
        self.day_record(self.asha, date(2026, 10, 3), first_punch=time(9, 40), is_late=True)
        c = self.claim(
            kind=HolidayWorkClaim.KIND_OT_ALLOWANCE,
            work_date=rec.date,
            overtime_record=rec,
            minutes=30,
            shifts=Decimal("0.00"),
        )
        d = self.detail(c)
        self.assertEqual(d["requested"]["date"], "2026-10-03")
        self.assertEqual(d["why"], "Worked 2 h 40 min past the shift end 18:00 (last punch 20:40)")
        day = d["evidence"]["requestedDay"]
        # 09:40 against 09:00 + the 15 min grace of the shift
        self.assertEqual((day["isLate"], day["lateMinutes"], day["earns"]), (True, 25, 1.0))

    def test_ot_shift_placed_by_hr_waits_for_hr_after_the_head(self):
        c = self.claim(
            kind=HolidayWorkClaim.KIND_OT_SHIFT,
            work_date=OT_SHIFT_DAY,
            overtime_record=self.shift_rec,
            shifts=Decimal("0.75"),
            hr_step=True,
            use_date=USE_DAY,
            use_shifts=Decimal("0.75"),
            raised_by_role=HolidayWorkClaim.RAISED_BY_HR,
            requested_by="Cl_Admin",
            approval_trail=[{"role": "hod", "decision": "approved", "by": "CLB Cl", "at": UTC_AT, "comment": "OK"}],
        )
        d = self.detail(c)
        self.assertEqual((d["type"], d["typeLabel"]), ("ot_shift", "OT shift compensation (Type 2)"))
        self.assertEqual(d["why"], "Worked 5 h past the shift end 18:00 (last punch 23:00)")
        self.assertEqual(d["requested"]["shifts"], 0.75)
        self.assertEqual(d["value"]["text"], "0.75 shift")
        self.assertEqual(d["stage"], "Waiting for HR")
        self.assertEqual(d["submittedBy"], {"name": "Cl_Admin", "role": "hr"})
        self.assertEqual(
            d["trail"][1],
            {
                "role": "hod",
                "roleLabel": "Department Head",
                "name": "CLB Cl",
                "action": "approved",
                "at": IST_AT,
                "comment": "OK",
            },
        )
        # still waiting: no final decision yet, the head's remark is the latest one
        self.assertEqual((d["decidedAt"], d["remarks"]), (None, "OK"))

    def test_an_older_birthday_credit(self):
        d = self.detail(self.old_birthday())
        self.assertEqual((d["type"], d["typeLabel"]), ("birthday_credit", "Birthday credit"))
        self.assertEqual(d["earned"], {"date": "2026-10-09", "label": "Birthday on 9 Oct 2026"})
        self.assertEqual(d["why"], "No punches on record on the birthday (Fri 9 Oct 2026)")
        self.assertIsNone(d["expiresOn"])  # the claim window has no rule for a birthday credit

    def test_a_day_off_placed_from_one_credit(self):
        source = self.claim(status=HolidayWorkClaim.STATUS_APPROVED)
        c = self.claim(
            kind=HolidayWorkClaim.KIND_USE_BALANCE,
            work_date=USE_DAY,
            shifts=Decimal("0.50"),
            source_claim=source,
            hr_step=True,
            raised_by_role=HolidayWorkClaim.RAISED_BY_HR,
            requested_by="Cl_Admin",
        )
        d = self.detail(c)
        self.assertEqual((d["type"], d["typeLabel"]), ("use_balance", "Compensation day off (from balance)"))
        self.assertEqual(
            d["earned"],
            {
                "date": "2026-10-11",
                "label": "From the balance (earned on Sun 11 Oct 2026)",
                "sources": [{"date": "2026-10-11", "label": "Sunday worked on Sun 11 Oct 2026", "shifts": 0.5}],
            },
        )
        self.assertEqual(
            d["requested"], {"date": "2026-10-20", "label": "Tue 20 Oct 2026", "portion": None, "shifts": 0.5}
        )
        self.assertEqual(
            d["why"], "A day off taken from the compensation balance (0.50 shift: Sunday worked on Sun 11 Oct 2026)"
        )
        # one credit: its day is the earned day's evidence
        self.assertEqual(d["evidence"]["earnedDay"]["date"], "2026-10-11")
        self.assertEqual((d["expiresOn"], d["claimBy"], d["usableUntil"]), ("2026-11-08", "2026-11-08", "2026-10-31"))

    def test_a_day_off_from_the_balance_names_the_credits_it_takes(self):
        credit = CompensationLedger.objects.create(
            employee=self.asha, entry_type="credit", shifts=Decimal("1.00"), date=SUNDAY, source="holiday_work"
        )
        used = self.claim(
            kind=HolidayWorkClaim.KIND_USE_BALANCE,
            work_date=date(2026, 10, 15),
            shifts=Decimal("0.50"),
            status=HolidayWorkClaim.STATUS_APPROVED,
        )
        CompensationLedger.objects.create(
            employee=self.asha,
            entry_type="debit",
            shifts=Decimal("0.50"),
            date=used.work_date,
            source="redemption",
            claim=used,
        )
        waiting = self.claim(
            kind=HolidayWorkClaim.KIND_USE_BALANCE, work_date=USE_DAY, shifts=Decimal("1.00"), reason="Function"
        )
        out = cd.claim_details(claims.claim_queryset().filter(pk__in=[used.pk, waiting.pk]))
        source = {"date": "2026-10-11", "label": "Sunday worked on Sun 11 Oct 2026", "shifts": 0.5}
        self.assertEqual(out[used.pk]["earned"]["sources"], [source])  # consumed by its approved debit
        self.assertEqual(out[waiting.pk]["earned"]["sources"], [source])  # held by the waiting request: what is left
        self.assertEqual(out[waiting.pk]["requested"]["portion"], "full")
        self.assertEqual(credit.shifts, Decimal("1.00"))

    def test_a_request_cancelled_by_the_claim_window_is_expired(self):
        note = "Cancelled automatically: still waiting when its claim window ended on Saturday 31 Oct 2026."
        c = self.claim(
            status=HolidayWorkClaim.STATUS_REJECTED,
            reviewed_by=comp_expiry.SYSTEM_ACTOR,
            reviewed_at=datetime.fromisoformat(UTC_AT),
            review_comment=note,
            approval_trail=[
                {
                    "role": "system",
                    "decision": "rejected",
                    "by": comp_expiry.SYSTEM_ACTOR,
                    "at": UTC_AT,
                    "comment": note,
                }
            ],
        )
        d = self.detail(c)
        self.assertEqual((d["status"], d["statusLabel"], d["stage"]), ("expired", cd.EXPIRED_LABEL, None))
        self.assertEqual(
            d["trail"][-1],
            {
                "role": "system",
                "roleLabel": "System",
                "name": comp_expiry.SYSTEM_ACTOR,
                "action": "cancelled",
                "at": IST_AT,
                "comment": note,
            },
        )
        self.assertEqual((d["decidedAt"], d["remarks"]), (IST_AT, note))

    def test_hr_assigning_at_once_is_an_assignment_in_the_trail(self):
        c = self.claim(
            kind=HolidayWorkClaim.KIND_OT_ALLOWANCE,
            work_date=OT_ALLOW_DAY,
            overtime_record=self.allow_rec,
            minutes=30,
            shifts=Decimal("0.00"),
            use_date=USE_DAY,
            status=HolidayWorkClaim.STATUS_APPROVED,
            raised_by_role=HolidayWorkClaim.RAISED_BY_HR,
            requested_by="Cl_Admin",
            approval_trail=[
                {
                    "role": "hr",
                    "decision": "approved",
                    "by": "Cl_Admin",
                    "at": UTC_AT,
                    "comment": "Assigned by HR Cl_Admin",
                    "skipped": ["hod"],
                }
            ],
        )
        d = self.detail(c)
        self.assertEqual([e["action"] for e in d["trail"]], ["submitted", "assigned"])
        self.assertEqual((d["status"], d["stage"], d["decidedAt"]), ("approved", None, IST_AT))
        self.assertEqual(d["statusLabel"], "Approved: applies on Tuesday 20 Oct 2026")

    def test_a_decision_from_before_the_trail_keeps_its_own_stamps(self):
        c = self.claim(
            status=HolidayWorkClaim.STATUS_APPROVED,
            approval_trail=None,
            reviewed_by="Old Head",
            reviewed_at=datetime.fromisoformat(UTC_AT),
            review_comment="Fine",
        )
        d = self.detail(c)
        self.assertEqual(
            d["trail"][-1],
            {
                "role": None,
                "roleLabel": None,
                "name": "Old Head",
                "action": "approved",
                "at": IST_AT,
                "comment": "Fine",
            },
        )
        self.assertEqual((d["decidedAt"], d["remarks"]), (IST_AT, "Fine"))

    def test_every_punch_of_the_day_with_its_source(self):
        session = OnDutySession.objects.create(
            employee=self.asha, destination="ABC Traders", status="active", approval_trail=[]
        )
        OnDutyPunchVerification.objects.create(
            session=session,
            employee=self.asha,
            punch_date=SUNDAY,
            punch_time=time(12, 15),
            punch_type="OUT",
            punch_number=1,
            latitude=Decimal("11.1"),
            longitude=Decimal("77.3"),
            photo="",
            status="pending",
        )
        OnDutyOvertimePunch.objects.create(
            session=session,
            employee=self.asha,
            sequence=1,
            punch_date=SUNDAY,
            punch_time=time(19, 5),
            latitude=Decimal("11.1"),
            longitude=Decimal("77.3"),
            photo="",
        )
        day = self.detail(self.claim())["evidence"]["earnedDay"]
        self.assertEqual(
            [(p["time"], p["type"], p["sourceLabel"], p["counted"]) for p in day["punches"]],
            [
                ("09:00", "in", "Biometric", True),
                ("12:15", "out", "On-Duty (awaiting HR)", False),
                ("17:00", "out", "Biometric", True),
                ("19:05", "ot", "OT Punch 1", False),
            ],
        )
        # the first / last punch are the counted ones
        self.assertEqual((day["firstPunch"], day["lastPunch"]), ("09:00", "17:00"))

    def test_birthday_compensation_waiting_for_hr(self):
        u = self.use(
            portion="first_half",
            days=Decimal("0.50"),
            approval_trail=[{"role": "hod", "decision": "approved", "by": "CLB Cl", "at": UTC_AT, "comment": None}],
        )
        d = self.detail(u)
        self.assertEqual((d["type"], d["typeLabel"]), ("birthday_compensation", "Birthday Compensation"))
        self.assertEqual(d["earned"], {"date": "2026-10-09", "label": "Birthday on 9 Oct 2026"})
        self.assertEqual(
            d["requested"], {"date": "2026-10-20", "label": "Tue 20 Oct 2026", "portion": "first_half", "shifts": 0.5}
        )
        self.assertEqual(d["value"], {"shifts": 0.5, "minutes": None, "text": "0.50 day"})
        # Birthday Compensation: requested until the 8th of the next month (2026-12-02), placed in the birthday month
        self.assertEqual((d["stage"], d["reason"], d["expiresOn"]), ("Waiting for HR", "Family function", "2026-11-08"))
        self.assertEqual((d["claimBy"], d["usableFrom"], d["usableUntil"]), ("2026-11-08", "2026-10-01", "2026-10-31"))
        self.assertEqual(d["expiryLabel"], "Claim by 8 Nov (for an October day)")
        self.assertEqual([e["action"] for e in d["trail"]], ["submitted", "approved"])

    def test_birthday_compensation_withdrawn(self):
        u = self.use(status="withdrawn", withdrawn_by="CL1 Cl", withdrawn_at=datetime.fromisoformat(UTC_AT))
        d = self.detail(u)
        self.assertEqual((d["status"], d["statusLabel"], d["stage"]), ("withdrawn", "Withdrawn", None))
        self.assertEqual(
            d["trail"][-1],
            {
                "role": "employee",
                "roleLabel": "Employee",
                "name": "CL1 Cl",
                "action": "withdrawn",
                "at": IST_AT,
                "comment": None,
            },
        )
        self.assertEqual(d["decidedAt"], IST_AT)

    def test_never_a_salary_figure_and_always_the_india_offset(self):
        d = self.detail(self.claim())
        text = json.dumps(d).lower()
        for word in ("salary", "amount", "wage", "basic", "rs."):
            self.assertNotIn(word, text)
        stamps = [d["submittedAt"]] + [e["at"] for e in d["trail"] if e["at"]]
        self.assertTrue(all(s.endswith("+05:30") for s in stamps), stamps)

    def test_a_block_that_cannot_be_built_is_null(self):
        c = self.claim()
        with mock.patch.object(cd._Batch, "claim", side_effect=RuntimeError("boom")), self.assertLogs(cd.logger):
            out = cd.claim_details([c])
        self.assertEqual(out, {c.pk: None})


# ═════════════════════════════ the endpoints that carry it ═════════════════════════════


class EndpointTests(DetailBase):
    def setUp(self):
        super().setUp()
        self.sunday = self.claim(reason="Dispatch")
        self.bday = self.use()

    def assert_detail(self, row, kind):
        self.assertIn("compDetail", row)
        self.assertIsNotNone(row["compDetail"], row)
        self.assertEqual(row["compDetail"]["type"], kind)

    def test_the_employee_sees_it_on_their_claims_and_birthday_uses(self):
        items = self.get("/api/employee/compensation/claims", who=self.asha_t).json()["items"]
        self.assert_detail(items[0], "sunday_work")
        items = self.get("/api/employee/compensation/birthday/uses", who=self.asha_t).json()["items"]
        self.assert_detail(items[0], "birthday_compensation")

    def test_the_employee_sees_it_on_the_claim_of_an_ot_item(self):
        self.claim(
            kind=HolidayWorkClaim.KIND_OT_ALLOWANCE,
            work_date=OT_ALLOW_DAY,
            overtime_record=self.allow_rec,
            minutes=30,
            shifts=Decimal("0.00"),
            use_date=USE_DAY,
        )
        with mock.patch("api.overtime.refresh_employee_overtime"):
            # its month (2026-12-02 month filter): the view's own today is not pinned here
            body = self.get("/api/employee/compensation/ot", who=self.asha_t, month="2026-10").json()
        item = next(i for i in body["allowance"]["items"] if i["recordId"] == self.allow_rec.id)
        self.assert_detail(item["claim"], "ot_allowance")
        self.assertEqual(item["claim"]["compDetail"]["requested"]["date"], "2026-10-20")

    def test_the_department_head_sees_it_everywhere(self):
        body = self.get("/api/manager/pending-requests", who=self.hod).json()
        self.assert_detail(body["holidayWorkClaims"][0], "sunday_work")
        self.assert_detail(body["birthdayCompensationUses"][0], "birthday_compensation")
        rows = self.get("/api/manager/requests", who=self.hod, category="holiday_work").json()["items"]
        self.assert_detail(rows[0], "sunday_work")
        rows = self.get("/api/manager/requests", who=self.hod, category="birthday_compensation").json()["items"]
        self.assert_detail(rows[0], "birthday_compensation")
        # the decision's answer carries the block with the decision in its trail
        body = self.decide(self.sunday.id).json()
        self.assert_detail(body, "sunday_work")
        self.assertEqual(body["compDetail"]["status"], "approved")
        self.assertEqual([e["action"] for e in body["compDetail"]["trail"]], ["submitted", "approved"])

    def test_hr_sees_it_on_the_claims_and_birthday_uses(self):
        body = self.get("/api/compensation/claims", anyMonth="1").json()
        self.assert_detail(body["items"][0], "sunday_work")
        self.assert_detail(self.get(f"/api/compensation/claims/{self.sunday.id}").json(), "sunday_work")
        body = self.get("/api/compensation/birthday-compensation/uses").json()
        self.assert_detail(body["items"][0], "birthday_compensation")
        body = self.get(f"/api/compensation/birthday-compensation/uses/{self.bday.id}").json()
        self.assert_detail(body, "birthday_compensation")

    def test_the_placement_calendar_lists_its_placements_with_it(self):
        from .compensation_placement_views import _placements_json

        self.claim(
            kind=HolidayWorkClaim.KIND_USE_BALANCE,
            work_date=USE_DAY,
            shifts=Decimal("0.50"),
            hr_step=True,
            raised_by_role=HolidayWorkClaim.RAISED_BY_HR,
            requested_by="Cl_Admin",
        )
        rows = _placements_json(self.asha, TODAY)
        self.assert_detail(rows[0], "use_balance")

    def test_the_requests_hub_carries_it_on_the_compensation_kinds_only(self):
        placed = self.claim(
            kind=HolidayWorkClaim.KIND_USE_BALANCE,
            work_date=USE_DAY,
            shifts=Decimal("0.50"),
            hr_step=True,
            raised_by_role=HolidayWorkClaim.RAISED_BY_HR,
            requested_by="Cl_Admin",
        )
        LeaveRequest.objects.create(
            employee=self.asha, type="casual", start_date="2026-10-20", end_date="2026-10-20", approval_trail=[]
        )
        for params in ({}, {"page": "1", "pageSize": "50"}):
            items = self.get("/api/hr-requests", **params).json()["items"]
            by_key = {i["key"]: i for i in items}
            self.assert_detail(by_key[f"holiday_work-{self.sunday.id}"], "sunday_work")
            self.assert_detail(by_key[f"compensation_placement-{placed.id}"], "use_balance")
            self.assert_detail(by_key[f"birthday_compensation-{self.bday.id}"], "birthday_compensation")
            leave = next(i for i in items if i["kind"] == "leave")
            self.assertNotIn("compDetail", leave)


class MdHodApprovalsTests(MdBase):
    def test_the_md_sees_it_on_the_compensation_rows_only(self):
        self.one_of_every_kind()
        items = self.get(f"{MD_URL}/{self.manager.id}").json()["items"]
        by_kind = {i["kind"]: i for i in items}
        self.assertEqual(by_kind["holiday_work"]["compDetail"]["type"], "sunday_work")
        self.assertEqual(by_kind["birthday_compensation"]["compDetail"]["type"], "birthday_compensation")
        self.assertNotIn("compDetail", by_kind["leave"])


# ═════════════════════════════ what it costs ═════════════════════════════


class CostTests(DetailBase):
    def many(self, n: int) -> list:
        """n claims of every kind across n employees and dates, plus n Birthday Compensation uses."""
        made_claims, made_uses = [], []
        for i in range(n):
            emp = Employee.objects.create(
                employee_code=f"CDX{n}-{i}",
                first_name=f"X{i}",
                last_name="Cost",
                employment_type="staff",
                status="active",
                branch=self.ho,
                department=self.cutting,
                date_of_birth=date(1990, 10, 9),
            )
            EmployeeShiftAssignment.objects.create(employee=emp, shift=self.shift, effective_from=date(2026, 1, 1))
            day = date(2026, 10, 1) + timedelta(days=i % 12)
            AttendanceLog.objects.create(employee=emp, date=day, punch_time=time(9, 0), punch_type="IN")
            self.day_record(emp, day)
            rec = OvertimeRecord.objects.create(
                employee=emp,
                date=day,
                shift_end_time=time(18, 0),
                last_punch_out=time(19, 0),
                ot_minutes=60,
                ot_type=OvertimeRecord.OT_TYPE_ALLOWANCE,
                status=OvertimeRecord.STATUS_AUTO,
                allowance_minutes=30,
            )
            source = self.claim(employee=emp, work_date=SUNDAY, status=HolidayWorkClaim.STATUS_APPROVED)
            CompensationLedger.objects.create(
                employee=emp, entry_type="credit", shifts=Decimal("1.00"), date=SUNDAY, source="holiday_work"
            )
            made_claims += [
                source,
                self.claim(
                    employee=emp,
                    kind=HolidayWorkClaim.KIND_OT_ALLOWANCE,
                    work_date=day,
                    overtime_record=rec,
                    minutes=30,
                    shifts=Decimal("0.00"),
                ),
                self.claim(
                    employee=emp,
                    kind=HolidayWorkClaim.KIND_USE_BALANCE,
                    work_date=USE_DAY,
                    shifts=Decimal("0.50"),
                    source_claim=source,
                    hr_step=True,
                ),
                self.claim(employee=emp, kind=HolidayWorkClaim.KIND_USE_BALANCE, work_date=USE_DAY + timedelta(days=1)),
            ]
            made_uses.append(self.use(employee=emp, use_date=USE_DAY + timedelta(days=2)))
        return made_claims, made_uses

    def count(self, claim_rows, use_rows) -> int:
        # rows as a plain list reads them (no select_related): the employees, OT records and sources are read by the batch
        claim_rows = list(HolidayWorkClaim.objects.filter(pk__in=[c.pk for c in claim_rows]))
        use_rows = list(BirthdayCompensationUse.objects.filter(pk__in=[u.pk for u in use_rows]))
        cd.details_for(claim_rows[:1], use_rows[:1])  # warm the cached settings (the approval pipelines)
        with CaptureQueriesContext(connection) as ctx:
            by_claim, by_use = cd.details_for(claim_rows, use_rows)
        self.assertTrue(all(by_claim.values()) and all(by_use.values()))
        return len(ctx)

    def test_a_list_costs_the_same_whatever_its_length(self):
        small = self.count(*self.many(2))
        large = self.count(*self.many(9))
        self.assertEqual(small, large)
        # employees, OT records, source credits, config, the credit book (4), assignments, holidays, then the days (4),
        # inside one savepoint (2)
        self.assertLessEqual(large, 17)

    def test_the_hr_claims_list_adds_a_fixed_cost(self):
        def answer(n):
            self.many(n)
            self.get("/api/compensation/claims", anyMonth="1", pageSize="200")  # warm the cached settings
            with CaptureQueriesContext(connection) as real:
                body = self.get("/api/compensation/claims", anyMonth="1", pageSize="200").json()
            with (
                mock.patch.object(cd, "claim_details", side_effect=lambda rows, **kw: {}),
                CaptureQueriesContext(connection) as bare,
            ):
                self.get("/api/compensation/claims", anyMonth="1", pageSize="200")
            self.assertTrue(all(i["compDetail"] for i in body["items"]))
            return len(real) - len(bare)

        HolidayWorkClaim.objects.all().delete()
        BirthdayCompensationUse.objects.all().delete()
        first = answer(2)
        self.assertEqual(first, answer(6))
