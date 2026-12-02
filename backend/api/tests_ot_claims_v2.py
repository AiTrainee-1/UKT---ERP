"""
OT compensation claims v2 (owner brief 2026-11-30, ot_claims.py + ot_claims_views.py): a Type 1 late-in allowance and a
Type 2 OT shift value are placed on a CHOSEN date.

Covers: the engine (an allowance placed on a day moves its limits; the automatic rule stops for arrivals from
ot_claims_from; a legacy approved claim keeps its next working day; beyond the minutes the day stays Late), what is
available (given back, pending, used, rejected = available again), the calendars (late days and their minutes, days still
to come, whole Type 2 values, days off / before the cut / Payroll Done), the employee's claims (Type 1: the Department Head
alone; Type 2: the Department Head, then HR), HR's assignment (Type 1 applies at once; Type 2 is sent to the Department
Head, then HR since 2026-12-02: tests_type2_approval), duplicates, withdraw, the old-app fallback,
the switches, the Type 1 list additions and the HOD / Requests hub rows.

Fixtures (tests_compensation_engine.CompBase): shift 08:30-17:30, 10 min grace (on time until 08:40), 60 min lunch (480
working minutes: a quarter is 2 h). Today is pinned to Wednesday 25 Nov 2026; ot_claims_from 1 Nov 2026, claims_from
19 Nov 2026 (as on the dev database), so OT days 1-18 Nov are under the chosen-date rules although before claims_from.

Run via: DB_NAME=uktex_otv2 python manage.py test api.tests_ot_claims_v2 --noinput
"""

from datetime import date, time
from decimal import Decimal
from unittest import mock

from django.utils import timezone

from . import approval_workflow as approval
from . import compensation_views
from . import ot_claims
from . import tests_compensation_engine as base
from .models import (
    AttendanceDayRecord,
    CompensationLedger,
    Department,
    DepartmentManager,
    HolidayWorkClaim,
    ManagerDepartmentAssignment,
    Notification,
    OvertimeRecord,
    PayrollMonthClose,
    PayrollSettings,
)

TODAY = date(2026, 11, 25)  # a Wednesday
OT_FROM = date(2026, 11, 1)
CLAIMS_FROM = date(2026, 11, 19)
SAT_OCT31 = date(2026, 10, 31)  # before the cut; its next working day (Mon 2 Nov) is after it: given back
MON_OCT19 = date(2026, 10, 19)  # before the cut, next working day before it too: not a chosen-date item (its arrival
# is still never relaxed automatically: no automatic compensation from 1 Oct 2026, compensation_rules.AUTO_COMPENSATION_END)
MON2 = date(2026, 11, 2)
WED4 = date(2026, 11, 4)
THU5 = date(2026, 11, 5)
MON16 = date(2026, 11, 16)
THU19 = date(2026, 11, 19)
FRI20 = date(2026, 11, 20)
SAT21 = date(2026, 11, 21)  # a working Saturday on the fixture shift
SUN22 = date(2026, 11, 22)
MON23 = date(2026, 11, 23)
TUE24 = date(2026, 11, 24)
THU26 = date(2026, 11, 26)
DEC2 = date(2026, 12, 2)
DEC3 = date(2026, 12, 3)

TODAY_PATCHES = (
    "api.clock.ist_today",
    "api.attendance_final.ist_today",
    "api.ot_claims.ist_today",
    "api.ot_claims_views.ist_today",
    "api.compensation_claims.ist_today",
    "api.compensation_claims_views.ist_today",
    "api.compensation_placement_views.ist_today",
    "api.compensation_apply.ist_today",
    "api.holiday_work_views.ist_today",
    "api.request_window.ist_today",
    "api.employee_compensation_views.ist_today",
    "api.compensation_views.ist_today",
    "api.overtime.ist_today",
)


class OtV2Base(base.CompBase):
    CODE = "OTV1"

    def setUp(self):
        super().setUp()
        approval.clear_cache()
        self.addCleanup(approval.clear_cache)
        for target in TODAY_PATCHES:
            patch = mock.patch(target, return_value=TODAY)
            patch.start()
            self.addCleanup(patch.stop)
        self.config = self.on(
            allowance_enabled=True,
            shift_enabled=True,
            relaxation_enabled=True,
            pay_enabled=True,
            claims_from=CLAIMS_FROM,
            ot_claims_from=OT_FROM,
            ot_quarter_rule=True,
        )
        self.dept = Department.objects.create(name="OTV Cutting")
        self.emp.department = self.dept
        self.emp.first_name = "Asha"
        self.emp.save()
        self.boss = self.new_staff("OTVB", department=self.dept, first_name="Boss")
        manager = DepartmentManager.objects.create(employee=self.boss, can_approve_compensation=True)
        ManagerDepartmentAssignment.objects.create(manager=manager, department=self.dept)
        self.prod = self.new_staff("OTVP", employment_type="production")
        self.hr = base.hr_headers("otv_admin")
        self.me = base.bearer({"role": "employee", "employeeId": self.emp.id})
        self.hod = base.bearer({"role": "employee", "employeeId": self.boss.id})

    # ── fixtures ──
    def allowance(self, d, minutes=30, extra=75, status=OvertimeRecord.STATUS_AUTO, emp=None):
        return OvertimeRecord.objects.create(
            employee=emp or self.emp,
            date=d,
            shift_end_time=time(17, 30),
            last_punch_out=time(18, 45),
            ot_minutes=extra,
            ot_type=OvertimeRecord.OT_TYPE_ALLOWANCE,
            status=status,
            allowance_minutes=minutes,
        )

    def shift_ot(self, d, extra=360, suggested="0.75", emp=None):
        return OvertimeRecord.objects.create(
            employee=emp or self.emp,
            date=d,
            shift_end_time=time(17, 30),
            last_punch_out=time(23, 30),
            ot_minutes=extra,
            ot_type=OvertimeRecord.OT_TYPE_SHIFT,
            status=OvertimeRecord.STATUS_DETECTED,
            suggested_shifts=Decimal(suggested),
        )

    def claim(self, record, use_date, status="approved", kind=HolidayWorkClaim.KIND_OT_ALLOWANCE, **extra):
        fields = dict(
            employee=record.employee,
            kind=kind,
            work_date=record.date,
            overtime_record=record,
            shifts=Decimal("0"),
            minutes=record.allowance_minutes or None,
            use_date=use_date,
            status=status,
            raised_by_role="employee",
            approval_trail=[],
        )
        fields.update(extra)
        return HolidayWorkClaim.objects.create(**fields)

    def arrive(self, d, first, emp=None):
        self.worked(d, time(17, 30), first=first, emp=emp)

    def post_claim(self, source, use_date, who=None, **extra):
        body = {"source": source, "useDate": use_date.isoformat(), **extra}
        with self.captureOnCommitCallbacks(execute=True):
            return self.client.post(
                "/api/employee/compensation/ot/claims", body, content_type="application/json", **(who or self.me)
            )

    def assign(self, source, use_date, emp=None, **extra):
        body = {"employeeId": (emp or self.emp).id, "source": source, "useDate": use_date.isoformat(), **extra}
        with self.captureOnCommitCallbacks(execute=True):
            return self.client.post("/api/compensation/ot/assign", body, content_type="application/json", **self.hr)

    def hod_decide(self, claim_id, decision="approved"):
        body = {"status": decision}
        if decision == "rejected":
            body["comment"] = "Not this day, sorry"
        with self.captureOnCommitCallbacks(execute=True):
            return self.client.patch(
                f"/api/manager/holiday-work/{claim_id}/status", body, content_type="application/json", **self.hod
            )

    def hr_decide(self, claim_id, decision="approved"):
        body = {"status": decision}
        if decision == "rejected":
            body["comment"] = "Not this day, sorry"
        with self.captureOnCommitCallbacks(execute=True):
            return self.client.patch(
                f"/api/compensation/placements/{claim_id}/decision", body, content_type="application/json", **self.hr
            )

    def calendar(self, source, month=None, who=None):
        params = {"source": source}
        if month:
            params["month"] = month
        return self.client.get("/api/employee/compensation/ot/calendar", params, **(who or self.me))

    @staticmethod
    def days(res) -> dict:
        return {d["date"]: d for d in res.json()["days"]}

    def items(self, who=None, month=None):
        # month: the month filter (2026-12-02); none = the default view (this month + last month's still open)
        res = self.client.get("/api/employee/compensation/ot", {"month": month} if month else {}, **(who or self.me))
        self.assertEqual(res.status_code, 200, res.content)
        return res.json()


# ── the engine ──────────────────────────────────────────────────────────────


class EngineTests(OtV2Base):
    def test_an_allowance_placed_on_a_day_moves_its_limits(self):
        record = self.allowance(MON16)
        self.claim(record, TUE24)
        self.arrive(TUE24, time(8, 55))  # 15 min after 08:40
        r = self.rec(TUE24)
        self.assertFalse(r.is_late)
        self.assertEqual(r.compensation_kind, "ot_allowance")
        self.assertIn("earned on 16 Nov, placed on this day", r.compensation_note)

    def test_beyond_the_minutes_the_day_stays_late(self):
        self.claim(self.allowance(MON16), TUE24)
        self.arrive(TUE24, time(9, 20))  # 40 min late: more than the 30 min allowance
        r = self.rec(TUE24)
        self.assertTrue(r.is_late)
        self.assertEqual(r.compensation_kind, "")

    def test_a_pending_claim_moves_nothing(self):
        self.claim(self.allowance(MON16), TUE24, status="pending")
        self.arrive(TUE24, time(8, 55))
        self.assertTrue(self.rec(TUE24).is_late)

    def test_the_automatic_rule_stops_for_arrivals_from_the_cut(self):
        self.worked(SAT_OCT31, time(18, 45))  # 75 min: a 30 min allowance under the old rule
        self.arrive(MON2, time(8, 55))
        r = self.rec(MON2)
        self.assertTrue(r.is_late)
        self.assertEqual(r.compensation_kind, "")
        # an arrival before the cut but on/after 1 Oct 2026 is never automatic either (AUTO_COMPENSATION_END, a code
        # constant: owner 2026-12-01)
        self.worked(date(2026, 10, 28), time(18, 45))
        self.arrive(date(2026, 10, 29), time(8, 55))
        self.assertEqual(self.rec(date(2026, 10, 29)).compensation_kind, "")
        # an arrival before 1 Oct 2026 keeps the automatic rule (history)
        self.worked(date(2026, 9, 28), time(18, 45))
        self.arrive(date(2026, 9, 29), time(8, 55))
        self.assertEqual(self.rec(date(2026, 9, 29)).compensation_kind, "ot_allowance")

    def test_a_legacy_approved_claim_keeps_its_next_working_day(self):
        self.worked(THU19, time(18, 45))
        record = self.allowance(THU19)
        self.claim(record, None)  # approved under the 2026-11-19 flow: no date
        self.arrive(FRI20, time(8, 55))
        r = self.rec(FRI20)
        self.assertFalse(r.is_late)
        self.assertEqual(r.compensation_kind, "ot_allowance")
        self.assertIn("earned from", r.compensation_note)


# ── what is available ───────────────────────────────────────────────────────


class AvailabilityTests(OtV2Base):
    def test_given_back_automatic_and_dated_items(self):
        given = self.allowance(SAT_OCT31)
        old = self.allowance(MON_OCT19)
        new = self.allowance(THU5, minutes=60, extra=130)
        body = self.items()
        self.assertTrue(body["isStaff"])
        self.assertEqual(body["today"], TODAY.isoformat())
        self.assertEqual(body["otClaimsFrom"], OT_FROM.isoformat())
        by_id = {i["recordId"]: i for i in body["allowance"]["items"]}
        self.assertEqual((by_id[given.id]["status"], by_id[given.id]["givenBack"]), ("available", True))
        # the automatic one is October's history: the default view lists what is still open, its month lists it
        self.assertNotIn(old.id, by_id)
        october = {i["recordId"]: i for i in self.items(month="2026-10")["allowance"]["items"]}
        self.assertEqual(october[old.id]["status"], "auto")
        self.assertFalse(october[old.id]["canClaim"])
        self.assertEqual(by_id[new.id]["source"], f"allowance:{new.id}")
        self.assertEqual((by_id[new.id]["minutes"], by_id[new.id]["canClaim"]), (60, True))
        self.assertEqual(body["allowance"]["available"], 2)
        self.assertEqual(body["allowance"]["availableMinutes"], 90)
        self.assertEqual(body["hod"]["name"], "Boss OTVB")
        # newest first
        self.assertEqual([i["recordId"] for i in body["allowance"]["items"]], [new.id, given.id])

    def test_pending_used_and_a_rejection_frees_the_record(self):
        pending = self.allowance(WED4)
        used = self.allowance(THU5)
        rejected = self.allowance(MON16)
        self.claim(pending, DEC2, status="pending")
        self.claim(used, MON23)
        self.claim(rejected, DEC3, status="rejected", review_comment="Pick another day")
        by_id = {i["recordId"]: i for i in self.items()["allowance"]["items"]}
        self.assertEqual(by_id[pending.id]["status"], "pending")
        self.assertEqual(by_id[pending.id]["claim"]["stage"], "hod")
        self.assertTrue(by_id[pending.id]["claim"]["canWithdraw"])
        self.assertEqual((by_id[used.id]["status"], by_id[used.id]["useDate"]), ("used", MON23.isoformat()))
        self.assertEqual(by_id[used.id]["statusLabel"], "Used on Mon 23 Nov")
        self.assertEqual(by_id[rejected.id]["status"], "available")
        self.assertEqual(by_id[rejected.id]["claim"]["status"], "rejected")
        self.assertEqual(by_id[rejected.id]["claim"]["reviewComment"], "Pick another day")

    def test_type2_items(self):
        open_ot = self.shift_ot(MON23)  # after claims_from: the quarters credit (360 min of 480 = 0.75)
        early = self.shift_ot(WED4, extra=200, suggested="0.50")  # before claims_from: the ladder suggestion
        before_cut = self.shift_ot(date(2026, 10, 28))
        body = self.items()
        by_id = {i["recordId"]: i for i in body["shift"]["items"]}
        self.assertEqual((by_id[open_ot.id]["shifts"], by_id[open_ot.id]["status"]), (0.75, "available"))
        self.assertEqual(by_id[early.id]["shifts"], 0.5)
        self.assertNotIn(before_cut.id, by_id)
        self.assertEqual(body["shift"]["availableShifts"], 1.25)
        self.assertEqual(by_id[open_ot.id]["source"], f"overtime:{open_ot.id}")

    def test_a_production_employee_gets_an_empty_answer_not_a_404(self):
        prod_t = base.bearer({"role": "employee", "employeeId": self.prod.id})
        body = self.items(prod_t)
        self.assertFalse(body["isStaff"])
        self.assertEqual(body["allowance"]["items"], [])


# ── the calendars ───────────────────────────────────────────────────────────


class CalendarTests(OtV2Base):
    def setUp(self):
        super().setUp()
        self.record = self.allowance(MON16)
        self.arrive(MON23, time(8, 55))  # late 15 min: fits a 30 min allowance
        self.arrive(TUE24, time(9, 30))  # late 50 min: too late for it
        self.arrive(FRI20, time(8, 35))  # on time
        # Thu 19 Nov: no punch at all (absent)

    def test_type1_late_days_and_days_to_come(self):
        res = self.calendar(f"allowance:{self.record.id}")  # no month: this month
        self.assertEqual(res.status_code, 200, res.content)
        body = res.json()
        self.assertEqual(body["month"]["key"], "2026-11")
        self.assertIsNone(body["month"]["prev"])  # October is before the cut
        self.assertEqual(body["month"]["next"], "2026-12")
        self.assertEqual(body["today"], TODAY.isoformat())
        self.assertEqual(body["source"]["minutes"], 30)
        days = self.days(res)
        fits = days[MON23.isoformat()]
        self.assertEqual((fits["selectable"], fits["isLate"], fits["lateMinutes"]), (True, True, 15))
        late = days[TUE24.isoformat()]
        self.assertEqual((late["selectable"], late["lateMinutes"]), (False, 50))
        self.assertIn("more than the 30 min allowance", late["reason"])
        self.assertFalse(days[FRI20.isoformat()]["selectable"])
        self.assertIn("On time", days[FRI20.isoformat()]["reason"])
        self.assertFalse(days[THU19.isoformat()]["selectable"])
        self.assertEqual(days[SUN22.isoformat()]["status"], "off_day")
        today = days[TODAY.isoformat()]
        self.assertEqual((today["status"], today["selectable"]), ("today", True))
        self.assertEqual((days[THU26.isoformat()]["status"], days[THU26.isoformat()]["selectable"]), ("future", True))
        self.assertFalse(days[MON2.isoformat()]["selectable"])  # after the cut, nobody came: nothing to cover
        nxt = self.days(self.calendar(f"allowance:{self.record.id}", "2026-12"))
        self.assertTrue(nxt[DEC2.isoformat()]["selectable"])
        self.assertEqual(self.calendar(f"allowance:{self.record.id}", "2026-10").status_code, 400)

    def test_type1_a_day_holding_an_allowance_and_a_payroll_done_month(self):
        other = self.allowance(THU5)
        self.claim(other, THU26, status="pending")
        days = self.days(self.calendar(f"allowance:{self.record.id}"))
        self.assertEqual(days[THU26.isoformat()]["status"], "placed")
        PayrollMonthClose.objects.create(month=11, year=2026, finalized_at=timezone.now(), finalized_by="test")
        days = self.days(self.calendar(f"allowance:{self.record.id}"))
        self.assertEqual((days[MON23.isoformat()]["status"], days[MON23.isoformat()]["selectable"]), ("locked", False))
        res = self.post_claim(f"allowance:{self.record.id}", MON23)
        self.assertEqual((res.status_code, res.json()["code"]), (400, "locked"))

    def test_type2_only_days_taking_the_whole_value(self):
        ot = self.shift_ot(WED4)  # before claims_from: the ladder's 0.75
        self.rec(FRI20)
        AttendanceDayRecord.objects.filter(employee=self.emp, date=FRI20).update(
            status="half_shift", shifts_earned=Decimal("0.50"), source="manual"
        )
        res = self.calendar(f"overtime:{ot.id}")
        self.assertEqual(res.status_code, 200, res.content)
        days = self.days(res)
        self.assertEqual(res.json()["source"]["shifts"], 0.75)
        absent = days[THU19.isoformat()]
        self.assertEqual((absent["selectable"], absent["amounts"]), (True, [0.75]))
        half = days[FRI20.isoformat()]
        self.assertFalse(half["selectable"])
        self.assertIn("placed whole", half["reason"])
        self.assertEqual(days[THU26.isoformat()]["amounts"], [0.75])

    def test_the_hr_calendar_takes_an_allowance_source(self):
        res = self.client.get(
            "/api/compensation/placements/calendar",
            {"employeeId": self.emp.id, "month": "2026-11", "source": f"allowance:{self.record.id}"},
            **self.hr,
        )
        self.assertEqual(res.status_code, 200, res.content)
        body = res.json()
        self.assertEqual((body["source"]["type"], body["source"]["minutes"]), ("allowance", 30))
        self.assertTrue(body["source"]["assignAtOnce"])
        self.assertEqual(body["approvalPath"], "HR (applies at once)")
        days = self.days(res)
        self.assertEqual(days[MON23.isoformat()]["lateMinutes"], 15)
        self.assertTrue(days[MON23.isoformat()]["selectable"])


# ── the employee's claims ───────────────────────────────────────────────────


class EmployeeClaimTests(OtV2Base):
    def test_type1_goes_to_the_head_alone_and_applies_on_the_day(self):
        self.worked(MON16, time(18, 45))  # 75 min past 17:30: the 30 min allowance the record says
        record = self.allowance(MON16)
        self.arrive(MON23, time(8, 55))
        res = self.post_claim(f"allowance:{record.id}", MON23, reason="Traffic")
        self.assertEqual(res.status_code, 201, res.content)
        body = res.json()
        self.assertEqual(body["message"], "Sent to Boss OTVB for approval.")
        data = body["claim"]
        self.assertEqual((data["kind"], data["hrStep"], data["stage"]), ("ot_allowance", False, "hod"))
        self.assertEqual((data["useDate"], data["minutes"], data["otDate"]), (MON23.isoformat(), 30, MON16.isoformat()))
        self.assertEqual(data["what"], "OT allowance 30 min on Mon 23 Nov")
        # the head's list carries the date
        pending = self.client.get("/api/manager/pending-requests", **self.hod).json()
        row = next(c for c in pending["holidayWorkClaims"] if c["id"] == data["id"])
        self.assertEqual((row["useDate"], row["minutes"], row["what"]), (MON23.isoformat(), 30, data["what"]))
        self.assertTrue(self.rec(MON23).is_late)
        res = self.hod_decide(data["id"])
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.json()["effect"], "Late-in allowance of 30 min applies on 23 Nov.")
        stored = AttendanceDayRecord.objects.get(employee=self.emp, date=MON23)
        self.assertFalse(stored.is_late)
        self.assertEqual(stored.compensation_kind, "ot_allowance")
        item = next(i for i in self.items()["allowance"]["items"] if i["recordId"] == record.id)
        self.assertEqual((item["status"], item["useDate"]), ("used", MON23.isoformat()))

    def test_type2_goes_to_the_head_then_hr(self):
        self.worked(MON23, time(23, 30))  # 360 min: 0.75 by the quarters rule
        ot = self.shift_ot(MON23)
        res = self.post_claim(f"overtime:{ot.id}", DEC2)
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(res.json()["message"], "Sent to Boss OTVB for approval, then HR.")
        data = res.json()["claim"]
        self.assertEqual((data["kind"], data["hrStep"], data["useShifts"]), ("ot_shift", True, 0.75))
        cid = data["id"]
        self.assertEqual(self.hod_decide(cid).status_code, 200)
        claim = HolidayWorkClaim.objects.get(pk=cid)
        self.assertEqual(claim.status, "pending")
        item = next(i for i in self.items()["shift"]["items"] if i["recordId"] == ot.id)
        self.assertEqual(item["status"], "pending_hr")
        hub = self.client.get("/api/hr-requests", {"kind": "compensation_placement"}, **self.hr).json()
        row = next(i for i in hub["items"] if i["id"] == cid)
        self.assertTrue(row["approval"]["canAct"]["hr"])
        self.assertEqual(row["extra"]["useDate"], DEC2.isoformat())
        self.assertEqual(self.hr_decide(cid).status_code, 200)
        entries = {e.entry_type: e for e in CompensationLedger.objects.filter(claim_id=cid)}
        self.assertEqual((entries["credit"].shifts, entries["debit"].date), (Decimal("0.75"), DEC2))
        ot.refresh_from_db()
        self.assertEqual(ot.status, OvertimeRecord.STATUS_ANNOUNCED)

    def test_duplicates_are_refused(self):
        record = self.allowance(MON16)
        other = self.allowance(THU5)
        self.assertEqual(self.post_claim(f"allowance:{record.id}", DEC2).status_code, 201)
        again = self.post_claim(f"allowance:{record.id}", DEC3)
        self.assertEqual((again.status_code, again.json()["code"]), (409, "already_claimed"))
        same_day = self.post_claim(f"allowance:{other.id}", DEC2)
        self.assertEqual((same_day.status_code, same_day.json()["code"]), (409, "already_claimed"))
        not_late = self.post_claim(f"allowance:{other.id}", SUN22)
        self.assertEqual((not_late.status_code, not_late.json()["code"]), (400, "day_not_eligible"))

    def test_a_rejection_frees_the_record_and_withdraw_works(self):
        record = self.allowance(MON16)
        cid = self.post_claim(f"allowance:{record.id}", DEC2).json()["claim"]["id"]
        self.assertEqual(self.hod_decide(cid, "rejected").status_code, 200)
        item = next(i for i in self.items()["allowance"]["items"] if i["recordId"] == record.id)
        self.assertEqual((item["status"], item["claim"]["status"]), ("available", "rejected"))
        cid2 = self.post_claim(f"allowance:{record.id}", DEC3).json()["claim"]["id"]
        res = self.client.delete(f"/api/employee/compensation/claims/{cid2}", **self.me)
        self.assertEqual(res.status_code, 204)
        self.assertEqual(self.post_claim(f"allowance:{record.id}", DEC3).status_code, 201)

    def test_snake_case_body(self):
        record = self.allowance(MON16)
        with self.captureOnCommitCallbacks(execute=True):
            res = self.client.post(
                "/api/employee/compensation/ot/claims",
                {"source": f"allowance:{record.id}", "use_date": DEC2.isoformat()},
                content_type="application/json",
                **self.me,
            )
        self.assertEqual(res.status_code, 201, res.content)

    def test_the_old_endpoint_places_an_allowance_on_the_next_working_day(self):
        record = self.allowance(SAT21)  # next working day: Mon 23 Nov (late 15 min: fits)
        self.arrive(MON23, time(8, 55))
        res = self.client.post(
            "/api/employee/compensation/claims",
            {"kind": "ot_allowance", "date": SAT21.isoformat(), "overtime_record_id": record.id},
            content_type="application/json",
            **self.me,
        )
        self.assertEqual(res.status_code, 201, res.content)
        claim = HolidayWorkClaim.objects.get(overtime_record=record)
        self.assertEqual((claim.use_date, claim.status, claim.hr_step), (MON23, "pending", False))
        # a plain Type 2 credit claim without a date is refused since 2026-12-02 (the Department Head alone would
        # decide it): it is placed on a chosen day (tests_type2_approval.DatelessCreditTests)
        ot = self.shift_ot(MON23)
        res = self.client.post(
            "/api/employee/compensation/claims",
            {"kind": "ot_shift", "date": MON23.isoformat(), "overtimeRecordId": ot.id},
            content_type="application/json",
            **self.me,
        )
        self.assertEqual((res.status_code, res.json()["code"]), (400, "use_ot_shift_claims"))
        self.assertFalse(HolidayWorkClaim.objects.filter(overtime_record=ot).exists())

    def test_approval_is_refused_when_a_past_day_is_no_longer_late_within_the_minutes(self):
        self.worked(MON16, time(18, 45))
        record = self.allowance(MON16)
        self.arrive(MON23, time(8, 55))
        cid = self.post_claim(f"allowance:{record.id}", MON23).json()["claim"]["id"]
        self.arrive(MON23, time(9, 30))  # a corrected punch: 50 min late now
        res = self.hod_decide(cid)
        self.assertEqual(res.status_code, 409, res.content)
        self.assertEqual(res.json()["code"], "claim_refused")
        self.assertIn("Late by 50 min", res.json()["error"])

    def test_switched_off_and_no_hod(self):
        record = self.allowance(MON16)
        base.set_config(allowance_enabled=False)
        res = self.post_claim(f"allowance:{record.id}", DEC2)
        self.assertEqual((res.status_code, res.json()["code"]), (403, "switched_off"))
        base.set_config(allowance_enabled=True)
        ps = PayrollSettings.get()
        ps.compensation_feature_enabled = False
        ps.save()
        res = self.post_claim(f"allowance:{record.id}", DEC2)
        self.assertEqual((res.status_code, res.json()["code"]), (403, "switched_off"))
        self.assertEqual(self.assign(f"allowance:{record.id}", DEC2).status_code, 403)
        ps.compensation_feature_enabled = True
        ps.save()
        lonely = self.new_staff("OTVL", department=Department.objects.create(name="OTV Lonely"))
        mine = self.allowance(MON16, emp=lonely)
        res = self.post_claim(
            f"allowance:{mine.id}", DEC2, who=base.bearer({"role": "employee", "employeeId": lonely.id})
        )
        self.assertEqual((res.status_code, res.json()["code"]), (409, "no_hod"))


# ── HR's assignment ─────────────────────────────────────────────────────────


class HrAssignTests(OtV2Base):
    def test_type1_applies_at_once(self):
        record = self.allowance(MON16)
        self.arrive(MON23, time(8, 55))
        res = self.assign(f"allowance:{record.id}", MON23)
        self.assertEqual(res.status_code, 201, res.content)
        data = res.json()["claim"]
        self.assertEqual((data["status"], data["raisedByRole"]), ("approved", "hr"))
        self.assertTrue(res.json()["message"].startswith("Applied:"))
        stored = AttendanceDayRecord.objects.get(employee=self.emp, date=MON23)
        self.assertEqual((stored.is_late, stored.compensation_kind), (False, "ot_allowance"))
        claim = HolidayWorkClaim.objects.get(pk=data["id"])
        self.assertEqual(claim.approval_trail[0]["comment"], "Assigned by HR Asha HR")
        self.assertTrue(
            Notification.objects.filter(employee=self.emp, dedupe_key=f"claim:{claim.id}:assigned").exists()
        )
        # the employee's history shows it
        claims = self.client.get("/api/employee/compensation/claims", **self.me).json()["items"]
        self.assertEqual(claims[0]["useDate"], MON23.isoformat())

    def test_type2_is_sent_to_the_head_then_hr_never_applied_at_once(self):
        # owner 2026-12-02 (the 30 Nov "HR assign applies at once" reversed for Type 2): tests_type2_approval has the rest
        self.worked(MON23, time(23, 30))  # the approval works the day and its OT row out again: punches back it
        ot = self.shift_ot(MON23)
        res = self.assign(f"overtime:{ot.id}", DEC2)
        self.assertEqual(res.status_code, 201, res.content)
        body = res.json()
        self.assertEqual((body["applied"], body["stage"], body["hodName"]), (False, "hod", "Boss OTVB"))
        cid = body["claim"]["id"]
        self.assertFalse(CompensationLedger.objects.filter(claim_id=cid).exists())
        ot.refresh_from_db()
        self.assertEqual(ot.status, "detected")
        self.assertEqual(self.hod_decide(cid).status_code, 200)
        self.assertEqual(self.hr_decide(cid).status_code, 200)
        entries = {e.entry_type: e for e in CompensationLedger.objects.filter(claim_id=cid)}
        self.assertEqual((entries["credit"].shifts, entries["debit"].shifts), (Decimal("0.75"), Decimal("0.75")))
        ot.refresh_from_db()
        self.assertEqual((ot.status, ot.compensation_type), ("announced", "relaxation"))
        balance = self.client.get("/api/compensation/ot/balance", {"employeeId": self.emp.id}, **self.hr).json()
        item = next(i for i in balance["shift"]["items"] if i["recordId"] == ot.id)
        self.assertEqual((item["status"], item["useDate"]), ("placed", DEC2.isoformat()))

    def test_the_older_type2_assign_body_still_works(self):
        res = self.client.post(
            "/api/compensation/ot/assign",
            {"records": [{"employeeId": self.emp.id, "date": "2026-10-28"}], "mode": "pay"},
            content_type="application/json",
            **self.hr,
        )
        self.assertEqual(res.status_code, 400)  # no such record: the old handler answered
        self.assertIn("skipped", res.json())

    def test_the_type1_list_carries_the_claim_status(self):
        available = self.allowance(THU5)
        used = self.allowance(MON16)
        self.claim(used, MON23)
        old = self.allowance(MON_OCT19)
        records = list(OvertimeRecord.objects.filter(pk__in=[available.pk, used.pk, old.pk]).select_related("employee"))
        info = compensation_views._ot_claim_info(records, self.config, TODAY)
        rows = {r.pk: compensation_views._ot_dict(r, None, {}, info.get(r.pk)) for r in records}
        self.assertEqual((rows[available.pk]["claimStatus"], rows[available.pk]["canAssign"]), ("available", True))
        self.assertTrue(rows[available.pk]["canAssignDate"])
        self.assertEqual((rows[used.pk]["claimStatus"], rows[used.pk]["useDate"]), ("used", MON23.isoformat()))
        self.assertIsNotNone(rows[used.pk]["claimId"])
        self.assertEqual(rows[old.pk]["claimStatus"], "auto")
        self.assertFalse(rows[old.pk]["canAssign"])

    def test_branch_scope_and_an_unknown_record(self):
        res = self.assign("allowance:999999", DEC2)
        self.assertEqual(res.status_code, 404)
        res = self.assign("nonsense", DEC2)
        self.assertEqual((res.status_code, res.json()["code"]), (400, "invalid"))


class HelperTests(OtV2Base):
    def test_given_back_needs_the_next_working_day_after_the_cut(self):
        self.assertTrue(ot_claims.is_v2_allowance(self.allowance(SAT_OCT31), self.config))
        self.assertFalse(ot_claims.is_v2_allowance(self.allowance(MON_OCT19), self.config))
        self.assertTrue(ot_claims.is_v2_shift(self.shift_ot(MON2), self.config))
        self.assertFalse(ot_claims.is_v2_shift(self.shift_ot(date(2026, 10, 30)), self.config))

    def test_parse_source(self):
        self.assertEqual(ot_claims.parse_source("allowance:12"), ("allowance", 12))
        self.assertEqual(ot_claims.parse_source({"type": "overtime", "id": "5"}), ("overtime", 5))
        for bad in ("claim:3", "allowance:x", None, "overtime:-1"):
            with self.assertRaises(Exception):
                ot_claims.parse_source(bad)
