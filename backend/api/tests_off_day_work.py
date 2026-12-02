"""
Sunday / holiday work valued by the system and claimed like a Type 2 OT shift; Birthday Compensation's request deadline;
`expired` ledger debits never used as a day (owner brief 2026-12-02; off_day_work.py, ot_claims.py, compensation_claims.py,
holiday_work_views.py, compensation_placement*.py, birthday_compensation.py).

Covers:
  A. detection: one off_day row per worked Sunday / declared holiday / off Saturday from 1 Oct 2026, valued by the engine
     (the day's shifts in quarters, at most 1.00), hidden from OvertimeRecord.objects; refreshed, pruned, frozen by a
     claim; the OT detection job runs it
  B. the employee's Type 2 list: the item (type shift, source overtime:<id>, statusLabel "Sunday work" / "Holiday work:
     <name>" / "Off Saturday work"), the calendar (whole value, earned month only), October expired
  C. the claim: a holiday_work claim naming the row, hr_step (the Department Head, then HR), the effect on approval
     (credit + debit + the day relaxed), duplicates, a day already claimed the old way, the value re-checked at approval,
     no Department Head
  D. the old free-value path closed: POST employee claims refused, GET compensation not claimable, HR raise / placements
     only the system value and the Department Head then HR, the eligible list's suggestedShifts, HR's assign
  E. `expired` debits: never a day top-up (engine), never granted (granted_for_day, the placement calendar), never used /
     redeemed / taken (balance figures, the HR report, the mobile year history)
  F. Birthday Compensation: requested until the 8th of the next month (claim_deadline), placed in the birthday month

Fixtures: tests_ot_claims_v2.OtV2Base (today Wednesday 25 Nov 2026, the 08:30-17:30 shift, the Department Head "Boss").

Run via: DB_NAME=uktex_sunhol python manage.py test api.tests_off_day_work --noinput
"""

from datetime import date, time, timedelta
from decimal import Decimal
from unittest import mock

from . import comp_window
from . import compensation_claims as claims
from . import off_day_work
from . import tests_compensation_engine as base
from .attendance_final import _holiday_dates_for_month
from .compensation_apply import granted_for_day
from .models import (
    AttendanceDayRecord,
    CompensationLedger,
    DepartmentManager,
    EmployeeShiftAssignment,
    Holiday,
    HolidayWorkClaim,
    OvertimeRecord,
)
from .tests_ot_claims_v2 import TODAY, OtV2Base

SUN1 = date(2026, 11, 1)
SUN8 = date(2026, 11, 8)
SUN15 = date(2026, 11, 15)
SUN22 = date(2026, 11, 22)
MON23 = date(2026, 11, 23)
TUE24 = date(2026, 11, 24)
FRI20 = date(2026, 11, 20)
THU26 = date(2026, 11, 26)
DEC3 = date(2026, 12, 3)
OCT25 = date(2026, 10, 25)  # a Sunday before the November claim deadline passed (claim by 8 Nov): expired on 25 Nov
SEP27 = date(2026, 9, 27)  # a Sunday before 1 Oct 2026: the earlier rules
TUE10 = date(2026, 11, 10)  # a declared holiday below


class OffDayBase(OtV2Base):
    CODE = "OFD1"

    def setUp(self):
        super().setUp()
        patch = mock.patch("api.off_day_work.ist_today", return_value=TODAY)
        patch.start()
        self.addCleanup(patch.stop)
        for target in ("api.whatsapp_approvals.notify_decision", "api.whatsapp_hod.request_waiting"):
            wa = mock.patch(target, return_value=None)
            wa.start()
            self.addCleanup(wa.stop)
        # the owner's claim deadline (the 8th of the next month) and Sunday / holiday work on
        self.config = base.set_config(holiday_work_enabled=True, expiry_enabled=True, expiry_claim_until_day=8)
        _holiday_dates_for_month.cache_clear()

    # ── fixtures ──
    def work_off_day(self, d, last=time(17, 30), emp=None):
        """A full day worked on `d` (in, lunch, back, out) and the day worked out."""
        self.worked(d, last, emp=emp)
        return self.rec(d, emp)

    def half_off_day(self, d, emp=None):
        self.punch(d, time(8, 30), time(12, 45), emp=emp)
        return self.rec(d, emp)

    def sync(self, d_from=SUN1, d_to=TODAY, emp=None):
        return off_day_work.sync_off_days(d_from, d_to, [(emp or self.emp).id])

    def row(self, d, emp=None):
        return OvertimeRecord.all_objects.filter(
            employee=emp or self.emp, date=d, ot_type=OvertimeRecord.OT_TYPE_OFF_DAY
        ).first()

    def shift_items(self, who=None, month=None):
        return {i["source"]: i for i in self.items(who, month)["shift"]["items"]}

    def claim_sunday(self, d=SUN22, use=TUE24):
        self.work_off_day(d)
        self.sync()
        res = self.post_claim(f"overtime:{self.row(d).id}", use)
        self.assertEqual(res.status_code, 201, res.content)
        return HolidayWorkClaim.objects.get(pk=res.json()["claim"]["id"])


# ── A. detection ─────────────────────────────────────────────────────────────


class DetectionTests(OffDayBase):
    def test_a_worked_sunday_gets_one_row_valued_by_the_engine(self):
        rec = self.work_off_day(SUN22)
        self.assertEqual((rec.status, rec.shifts_earned), ("present", Decimal("1.00")))
        self.sync()
        row = self.row(SUN22)
        self.assertIsNotNone(row)
        self.assertEqual((row.status, row.suggested_shifts, row.ot_minutes), ("detected", Decimal("1.00"), 0))
        # never an OT row: every OT reader keeps OvertimeRecord.objects
        self.assertFalse(OvertimeRecord.objects.filter(pk=row.pk).exists())
        self.sync()  # idempotent
        self.assertEqual(OvertimeRecord.all_objects.filter(ot_type="off_day").count(), 1)

    def test_a_half_day_is_valued_in_quarters_and_a_working_day_gets_nothing(self):
        rec = self.half_off_day(SUN15)
        self.work_off_day(MON23)
        self.sync()
        self.assertEqual(self.row(SUN15).suggested_shifts, off_day_work.quarters(rec.shifts_earned))
        self.assertIsNone(self.row(MON23))

    def test_value_rounded_down_capped_and_nothing_below_a_quarter(self):
        self.assertEqual(off_day_work.quarters(Decimal("0.60")), Decimal("0.50"))
        self.assertEqual(off_day_work.quarters(Decimal("1.40")), Decimal("1.00"))
        rec = AttendanceDayRecord(status="present", shifts_earned=Decimal("0.20"), first_punch=time(9, 0))
        self.assertIsNone(off_day_work.value_of(rec))
        rec = AttendanceDayRecord(status="present", shifts_earned=Decimal("1.00"))
        self.assertIsNone(off_day_work.value_of(rec), "no punch, not set by hand: not worked")

    def test_a_declared_holiday_and_an_off_saturday_are_off_days_too(self):
        Holiday.objects.create(name="Diwali", date=TUE10)
        _holiday_dates_for_month.cache_clear()
        EmployeeShiftAssignment.objects.filter(employee=self.emp).update(saturday_off=True)
        self.work_off_day(TUE10)
        self.work_off_day(date(2026, 11, 21))  # Saturday, off on this shift now
        self.sync()
        self.assertIsNotNone(self.row(TUE10))
        self.assertIsNotNone(self.row(date(2026, 11, 21)))

    def test_nothing_before_1_october_2026(self):
        self.work_off_day(SEP27)
        off_day_work.sync_off_days(date(2026, 9, 1), TODAY, [self.emp.id])
        self.assertIsNone(self.row(SEP27))

    def test_the_value_follows_the_day_and_a_row_whose_day_no_longer_qualifies_goes(self):
        self.work_off_day(SUN22)
        self.sync()
        self.half_off_day(SUN22)
        self.sync()
        self.assertEqual(self.row(SUN22).suggested_shifts, Decimal("0.50"))
        self.punch(SUN22, emp=self.emp)  # every punch removed
        self.rec(SUN22)
        self.sync()
        self.assertIsNone(self.row(SUN22))

    def test_a_row_named_by_an_open_claim_is_frozen(self):
        claim = self.claim_sunday()
        self.half_off_day(SUN22)
        self.sync()
        row = self.row(SUN22)
        self.assertEqual(row.suggested_shifts, Decimal("1.00"))
        self.punch(SUN22)
        self.rec(SUN22)
        self.sync()
        self.assertIsNotNone(self.row(SUN22), "kept while its claim waits")
        claim.refresh_from_db()
        self.assertEqual(claim.overtime_record_id, row.id)

    def test_switched_off_writes_nothing_and_the_detection_job_runs_it(self):
        self.work_off_day(SUN22)
        base.set_config(holiday_work_enabled=False)
        self.assertEqual(self.sync().created, 0)
        self.assertIsNone(self.row(SUN22))
        base.set_config(holiday_work_enabled=True)
        from . import overtime

        result = overtime.run_detection_job(today=TODAY)
        self.assertFalse(result["offDay"]["skipped"])
        self.assertIsNotNone(self.row(SUN22))


# ── B. the employee's Type 2 list ────────────────────────────────────────────


class ItemTests(OffDayBase):
    def test_a_worked_sunday_is_a_type_2_item_named_by_its_status_label(self):
        self.work_off_day(SUN22)
        items = self.shift_items()
        row = self.row(SUN22)
        self.assertIsNotNone(row, "the employee's own list brings the rows in step")
        item = items[f"overtime:{row.id}"]
        self.assertEqual(item["type"], "shift")
        self.assertEqual(item["shifts"], 1.0)
        self.assertEqual(item["status"], "available")
        self.assertEqual(item["statusLabel"], "Sunday work")
        self.assertTrue(item["canClaim"])
        self.assertTrue(item["offDay"])
        self.assertEqual(item["suggestedShifts"], 1.0)
        self.assertEqual(item["claimBy"], "2026-12-08")
        self.assertEqual((item["usableFrom"], item["usableUntil"]), ("2026-11-01", "2026-11-30"))
        self.assertIsNone(item["extraMinutes"])

    def test_holiday_and_off_saturday_labels(self):
        Holiday.objects.create(name="Diwali", date=TUE10)
        _holiday_dates_for_month.cache_clear()
        self.work_off_day(TUE10)
        items = self.shift_items()
        self.assertEqual(items[f"overtime:{self.row(TUE10).id}"]["statusLabel"], "Holiday work: Diwali")

    def test_october_sundays_are_expired_items(self):
        self.work_off_day(OCT25)
        off_day_work.sync_off_days(date(2026, 10, 1), TODAY, [self.emp.id])
        items = self.shift_items(month="2026-10")
        item = items[f"overtime:{self.row(OCT25).id}"]
        self.assertEqual(item["status"], "expired")
        self.assertFalse(item["canClaim"])

    def test_the_calendar_offers_only_days_of_the_earned_month_taking_the_whole_value(self):
        self.work_off_day(SUN22)
        self.work_off_day(MON23)  # a full day worked: takes nothing
        self.sync()
        source = f"overtime:{self.row(SUN22).id}"
        res = self.calendar(source, month="2026-11")
        self.assertEqual(res.status_code, 200, res.content)
        body = res.json()
        self.assertEqual(body["approvalPath"], "Your Department Head, then HR")
        self.assertTrue(body["source"]["canClaim"])
        days = self.days(res)
        self.assertTrue(days["2026-11-24"]["selectable"], days["2026-11-24"])  # absent
        self.assertEqual(days["2026-11-24"]["amounts"], [1.0])
        self.assertFalse(days["2026-11-23"]["selectable"])
        self.assertFalse(days["2026-11-29"]["selectable"])  # a Sunday
        self.assertEqual(days["2026-11-29"]["status"], "off_day")

    def test_a_day_claimed_the_old_way_is_not_offered_again(self):
        self.work_off_day(SUN15)
        HolidayWorkClaim.objects.create(
            employee=self.emp,
            kind="holiday_work",
            work_date=SUN15,
            shifts=Decimal("0.50"),
            status="pending",
            raised_by_role="hr",
            approval_trail=[],
        )
        item = self.shift_items()[f"overtime:{self.row(SUN15).id}"]
        self.assertEqual(item["status"], "pending_hod")
        self.assertFalse(item["canClaim"])
        res = self.post_claim(f"overtime:{self.row(SUN15).id}", TUE24)
        self.assertEqual(res.status_code, 409, res.content)
        self.assertEqual(res.json()["code"], "already_claimed")


# ── C. the claim ────────────────────────────────────────────────────────────


class ClaimTests(OffDayBase):
    def test_the_claim_is_a_holiday_work_claim_the_department_head_then_hr_decide(self):
        claim = self.claim_sunday()
        row = self.row(SUN22)
        self.assertEqual(claim.kind, "holiday_work")
        self.assertTrue(claim.hr_step)
        self.assertEqual(
            (claim.work_date, claim.use_date, claim.shifts, claim.use_shifts, claim.overtime_record_id),
            (SUN22, TUE24, Decimal("1.00"), Decimal("1.00"), row.id),
        )
        item = self.shift_items()[f"overtime:{row.id}"]
        self.assertEqual((item["status"], item["statusLabel"]), ("pending_hod", "Waiting for your Department Head"))
        detail = item["claim"]["compDetail"]
        self.assertEqual(detail["typeLabel"], "Sunday work")
        self.assertEqual(detail["requested"]["date"], TUE24.isoformat())

        self.assertEqual(self.hod_decide(claim.id).status_code, 200)
        claim.refresh_from_db()
        self.assertEqual(claim.status, "pending")
        self.assertFalse(CompensationLedger.objects.filter(claim=claim).exists())
        item = self.shift_items()[f"overtime:{row.id}"]
        self.assertEqual(item["status"], "pending_hr")

        self.assertEqual(self.hr_decide(claim.id).status_code, 200)
        claim.refresh_from_db()
        self.assertEqual(claim.status, "approved")
        credit = CompensationLedger.objects.get(claim=claim, entry_type="credit")
        debit = CompensationLedger.objects.get(claim=claim, entry_type="debit")
        self.assertEqual((credit.source, credit.date, credit.shifts), ("holiday_work", SUN22, Decimal("1.00")))
        self.assertEqual((debit.source, debit.date, debit.shifts), ("redemption", TUE24, Decimal("1.00")))
        self.assertEqual(self.rec(TUE24).shifts_earned, Decimal("1.00"))
        item = self.shift_items()[f"overtime:{row.id}"]
        self.assertEqual(item["status"], "placed")
        # the reports keep calling it Sunday compensation
        self.assertEqual(claims.claims_json([claim], for_role="hr")[0]["compType"], "sunday")

    def test_the_department_head_reads_the_chosen_day(self):
        claim = self.claim_sunday()
        row = claims.claims_json([claims.claim_queryset().get(pk=claim.pk)], for_role="hod")[0]
        self.assertTrue(row["reason"].startswith("Sunday work: 1.00 shift given on"), row["reason"])
        self.assertIsNone(row["overtime"])
        self.assertTrue(row["hrStep"])
        self.assertEqual(row["useDate"], TUE24.isoformat())
        self.assertEqual(row["dayKind"], "sunday")

    def test_twice_is_refused_and_a_rejection_gives_it_back(self):
        claim = self.claim_sunday()
        res = self.post_claim(f"overtime:{self.row(SUN22).id}", MON23)
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.json()["code"], "already_claimed")
        self.assertEqual(self.hod_decide(claim.id, "rejected").status_code, 200)
        item = self.shift_items()[f"overtime:{self.row(SUN22).id}"]
        self.assertEqual(item["status"], "available")
        self.assertTrue(item["canClaim"])

    def test_a_day_outside_the_earned_month_is_refused(self):
        self.work_off_day(SUN22)
        self.sync()
        res = self.post_claim(f"overtime:{self.row(SUN22).id}", DEC3)
        self.assertEqual(res.status_code, 400, res.content)
        self.assertEqual(res.json()["code"], "day_outside_window")

    def test_the_approval_rechecks_the_value(self):
        claim = self.claim_sunday()
        self.half_off_day(SUN22)
        res = self.hod_decide(claim.id)
        self.assertEqual(res.status_code, 409, res.content)
        self.assertIn("less than the 1.00 claimed", res.json()["error"])

    def test_no_department_head_is_refused_as_before(self):
        DepartmentManager.objects.all().delete()
        self.work_off_day(SUN22)
        self.sync()
        item = self.shift_items()[f"overtime:{self.row(SUN22).id}"]
        self.assertFalse(item["canClaim"])
        res = self.post_claim(f"overtime:{self.row(SUN22).id}", TUE24)
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.json()["code"], "no_hod")


# ── D. the old free-value path closed ─────────────────────────────────────────


class OldPathTests(OffDayBase):
    def test_the_old_employee_claim_is_refused_with_a_clear_code(self):
        self.work_off_day(SUN22)
        res = self.client.post(
            "/api/employee/compensation/claims",
            {"kind": "holiday_work", "date": SUN22.isoformat(), "shifts": 1, "reason": "Stock count"},
            content_type="application/json",
            **self.me,
        )
        self.assertEqual(res.status_code, 400, res.content)
        self.assertEqual(res.json()["code"], claims.HOLIDAY_WORK_MOVED_CODE)
        self.assertIn("OT shift (Type 2)", res.json()["error"])

    def test_the_compensation_list_points_to_the_type_2_section(self):
        self.work_off_day(SUN22)
        res = self.client.get("/api/employee/compensation", **self.me)
        self.assertEqual(res.status_code, 200, res.content)
        item = next(i for i in res.json()["items"] if i["key"] == f"hwd-{SUN22.isoformat()}")
        self.assertFalse(item["claimable"])
        self.assertEqual(item["statusLabel"], "Claim it under OT shift (Type 2)")
        self.assertEqual(item["suggestedShifts"], 1.0)
        self.assertIn("OT shift (Type 2)", item["claimMessage"])

    def test_hr_raise_takes_the_system_value_and_goes_to_the_head_then_hr(self):
        self.half_off_day(SUN22)
        body = {"workDate": SUN22.isoformat(), "reason": "Stock count", "employeeIds": [self.emp.id]}
        res = self.client.post(
            "/api/compensation/holiday-work", {**body, "shifts": 1}, content_type="application/json", **self.hr
        )
        self.assertEqual(res.status_code, 400, res.content)
        self.assertEqual(res.json()["problems"][0]["code"], claims.SYSTEM_VALUE_CODE)
        with self.captureOnCommitCallbacks(execute=True):
            res = self.client.post("/api/compensation/holiday-work", body, content_type="application/json", **self.hr)
        self.assertEqual(res.status_code, 201, res.content)
        claim = HolidayWorkClaim.objects.get(pk=res.json()["claims"][0]["id"])
        self.assertEqual((claim.shifts, claim.hr_step), (Decimal("0.50"), True))
        self.assertEqual(claim.overtime_record_id, self.row(SUN22).id)
        self.assertEqual(self.hod_decide(claim.id).status_code, 200)
        claim.refresh_from_db()
        self.assertEqual(claim.status, "pending", "HR decides last")
        self.assertEqual(self.hr_decide(claim.id).status_code, 200)
        self.assertEqual(CompensationLedger.objects.get(claim=claim, entry_type="credit").shifts, Decimal("0.50"))

    def test_the_eligible_list_suggests_the_value(self):
        self.half_off_day(SUN22)
        res = self.client.get("/api/compensation/holiday-work/eligible", {"date": SUN22.isoformat()}, **self.hr)
        self.assertEqual(res.status_code, 200, res.content)
        row = next(e for e in res.json()["employees"] if e["employeeId"] == self.emp.id)
        self.assertEqual(row["suggestedShifts"], 0.5)
        self.assertTrue(res.json()["systemValue"])

    def test_placements_accept_only_the_system_value_placed_whole(self):
        self.work_off_day(SUN22)
        cal = self.client.get(
            "/api/compensation/placements/calendar",
            {"employeeId": self.emp.id, "month": "2026-11", "source": f"holiday_work:{SUN22.isoformat()}"},
            **self.hr,
        )
        self.assertEqual(cal.status_code, 200, cal.content)
        source = cal.json()["source"]
        self.assertEqual((source["wholeValue"], source["suggestedShifts"], source["creditFixed"]), (True, 1.0, True))
        days = {d["date"]: d for d in cal.json()["days"]}
        self.assertEqual(days["2026-11-24"]["amounts"], [1.0])
        post = {"employeeId": self.emp.id, "source": f"holiday_work:{SUN22.isoformat()}", "useDate": TUE24.isoformat()}
        res = self.client.post(
            "/api/compensation/placements", {**post, "shifts": 0.5}, content_type="application/json", **self.hr
        )
        self.assertEqual((res.status_code, res.json()["code"]), (400, "whole_value"))
        res = self.client.post(
            "/api/compensation/placements",
            {**post, "shifts": 1, "creditShifts": 0.75},
            content_type="application/json",
            **self.hr,
        )
        self.assertEqual((res.status_code, res.json()["code"]), (400, claims.SYSTEM_VALUE_CODE))
        with self.captureOnCommitCallbacks(execute=True):
            res = self.client.post(
                "/api/compensation/placements", {**post, "shifts": 1}, content_type="application/json", **self.hr
            )
        self.assertEqual(res.status_code, 201, res.content)
        claim = HolidayWorkClaim.objects.get(pk=res.json()["claim"]["id"])
        self.assertEqual((claim.hr_step, claim.shifts, claim.use_shifts), (True, Decimal("1.00"), Decimal("1.00")))
        self.assertEqual(claim.overtime_record_id, self.row(SUN22).id)

    def test_hr_assign_of_a_sunday_waits_for_the_head_then_hr(self):
        self.work_off_day(SUN22)
        self.sync()
        res = self.assign(f"overtime:{self.row(SUN22).id}", TUE24)
        self.assertEqual(res.status_code, 201, res.content)
        claim = HolidayWorkClaim.objects.get(pk=res.json()["claim"]["id"])
        self.assertEqual((claim.status, claim.hr_step, claim.raised_by_role), ("pending", True, "hr"))
        self.assertIn("then HR", res.json()["message"])

    def test_days_before_1_october_keep_the_old_rules(self):
        self.assertIsNone(claims._off_day_rules("holiday_work", SEP27) or None)
        self.assertTrue(claims._off_day_rules("holiday_work", SUN22))


# ── E. expired debits are never a day used ───────────────────────────────────


class ExpiredDebitTests(OffDayBase):
    def setUp(self):
        super().setUp()
        self.credit = CompensationLedger.objects.create(
            employee=self.emp, entry_type="credit", shifts=Decimal("1.00"), date=SUN8, source="holiday_work"
        )
        # the expiry job's debit is dated the claim deadline: here a working day (Fri 20 Nov) nobody worked
        self.expired = CompensationLedger.objects.create(
            employee=self.emp,
            entry_type="debit",
            shifts=Decimal("1.00"),
            date=FRI20,
            source=CompensationLedger.SOURCE_EXPIRED,
            expires_entry=self.credit,
        )

    def test_the_engine_never_tops_the_day_up(self):
        rec = self.rec(FRI20)
        self.assertEqual((rec.status, rec.shifts_earned), ("absent", Decimal("0.00")))

    def test_it_is_never_granted_on_the_day(self):
        # an expired debit dated a day still to come (the deadline of a December credit, say) leaves the day free
        CompensationLedger.objects.create(
            employee=self.emp,
            entry_type="debit",
            shifts=Decimal("1.00"),
            date=THU26,
            source=CompensationLedger.SOURCE_EXPIRED,
            expires_entry=self.credit,
        )
        self.assertEqual(granted_for_day(self.emp, FRI20), Decimal("0"))
        self.assertEqual(granted_for_day(self.emp, THU26), Decimal("0"))
        from . import compensation_placement as places

        opt = places.option_for(places.day_options(self.emp, THU26, THU26, TODAY), THU26)
        self.assertEqual((opt.status, opt.earns, opt.selectable), ("future", Decimal("0"), True), opt.reason)
        self.assertIn(Decimal("1.00"), opt.amounts)

    def test_it_is_never_used_redeemed_or_taken(self):
        figures = claims.balance_figures([self.emp.id])[self.emp.id]
        self.assertEqual(
            (figures["used"], figures["expired"], figures["balance"]), (Decimal("0"), Decimal("1.00"), Decimal("0"))
        )
        res = self.client.get(
            "/api/compensation/reports",
            {"period": "month", "date": TODAY.isoformat(), "type": "holiday_work"},
            **self.hr,
        )
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.json()["sections"][0]["redemptions"], [])
        from .mobile_pay_compensation import history_for

        self.assertEqual(history_for(self.emp, 2026, TODAY)["balance"]["takenThisYear"], 0)


# ── F. Birthday Compensation: requested until the claim deadline ─────────────


class BirthdayDeadlineTests(OffDayBase):
    def test_the_deadline_is_the_8th_of_the_next_month(self):
        from . import birthday_compensation as bday

        self.assertEqual(bday.claim_deadline(date(2026, 11, 12)), date(2026, 12, 8))
        self.assertEqual(bday.claim_deadline(date(2026, 12, 31)), date(2027, 1, 8))
        base.set_config(expiry_claim_until_day=0)
        self.assertEqual(bday.claim_deadline(date(2026, 11, 12)), date(2026, 11, 30))

    def test_the_entitlement_stays_open_until_the_deadline(self):
        from . import birthday_compensation as bday

        base.set_config(birthday_enabled=True, birthday_claims_from=date(2026, 11, 1))
        self.emp.date_of_birth = date(1990, 11, 12)
        self.emp.save()
        birthday = date(2026, 11, 12)
        self.work_off_day(birthday)  # a Thursday worked: 1.00 day to place
        ent = bday.entitlement(self.emp, birthday, date(2026, 12, 3), with_options=False)
        self.assertEqual(ent.state, bday.STATE_AVAILABLE, ent.message)
        self.assertEqual(ent.deadline, date(2026, 12, 8))
        self.assertIn("Request it by 8 Dec", ent.message)
        self.assertEqual(bday.entitlement(self.emp, birthday, date(2026, 12, 9), with_options=False).state, "lapsed")
        block = bday.list_block(birthday, date(2026, 12, 3), True, False, bday.empty_summary())
        self.assertEqual(
            (block["state"], block["lapsesOn"], block["windowTo"]), ("available", "2026-12-08", "2026-11-30")
        )
        self.assertEqual(block["label"], "1.00 day to place by 8 Dec")
        json_ = bday.entitlement_json(bday.entitlement(self.emp, birthday, date(2026, 12, 3), with_options=False))
        self.assertEqual((json_["lapsesOn"], json_["month"]["to"]), ("2026-12-08", "2026-11-30"))

    def test_comp_window_kinds_unchanged_for_the_rule_kind_of_a_sunday(self):
        rules = comp_window.rules_for()
        self.assertEqual(rules.claim_by(SUN22, comp_window.KIND_HOLIDAY_WORK), date(2026, 12, 8))
        self.assertEqual(TODAY - timedelta(days=0), TODAY)


class MonthStripTests(OffDayBase):
    """GET /api/compensation/holiday-work/month: under the system-value rules a day's `eligible` counts only who worked
    at least a quarter shift (the HRMS month strip used to count every worker)."""

    def strip_day(self, d):
        res = self.client.get("/api/compensation/holiday-work/month", {"month": d.month, "year": d.year}, **self.hr)
        self.assertEqual(res.status_code, 200, res.content)
        return next(x for x in res.json()["days"] if x["date"] == d.isoformat())

    def test_a_worker_with_a_system_value_is_eligible(self):
        self.work_off_day(SUN22)
        day = self.strip_day(SUN22)
        self.assertEqual(day["worked"], 1)
        self.assertEqual(day["eligible"], 1)

    def test_a_worker_below_a_quarter_shift_is_not_counted_eligible(self):
        self.work_off_day(SUN22)
        with mock.patch("api.off_day_work.values_for", return_value={}):
            day = self.strip_day(SUN22)
        self.assertEqual(day["worked"], 1)
        self.assertEqual(day["eligible"], 0)
