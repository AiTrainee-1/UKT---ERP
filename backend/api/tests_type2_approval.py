"""
Type 2 (OT shift) compensation always needs the Department Head AND HR (owner 2026-12-02): whether the employee claims it
in the apps or HR submits it in the HRMS, the claim goes to the employee's Department Head first, then HR, and only the
final HR approval gives the day. HR's own submission is never the HR approval; an employee without a Department Head who
may approve it is refused (no_hod), nothing is invented. Type 1 (the late-in allowance) is unchanged: HR's assignment
applies at once. Type 2 Pay (paid in the salary, not a day off) is unchanged.

Every HR path that used to give a Type 2 day off at once:
  * POST /api/compensation/ot/assign {employeeId, source: overtime:<id>, useDate}           -> sent (ot_claims.create_claim)
  * POST /api/compensation/ot/assign {records, mode: relaxation} - a record under the chosen-date rules
                                                                                             -> sent (ot_claims.create_claim)
  * the same body - a record before the cut                       -> sent (ot_claims.create_relaxation_claim)
  * POST /api/compensation/ot/announce {compensationType: relaxation} (a direct balance credit) -> refused for Type 2
  * POST /api/compensation/placements with an overtime source (already the Department Head, then HR) -> still so
  * a dateless ot_shift credit (POST /api/employee/compensation/claims incl. older app builds, HR's POST
    /api/compensation/claims "Claim for employee"): the Department Head alone, then the balance -> refused for a record
    under the chosen-date rules (400 use_ot_shift_claims); the old list item points to Claims > OT shift (Type 2)

Fixtures: tests_ot_claims_v2.OtV2Base (today pinned to Wed 25 Nov 2026, ot_claims_from 1 Nov, claims_from 19 Nov; Asha
OTV1 in "OTV Cutting" whose head Boss OTVB may approve compensation).

Run via: DB_NAME=uktex_t2appr python manage.py test api.tests_type2_approval --noinput
"""

from datetime import date, time
from decimal import Decimal

from . import approval_workflow as approval
from . import compensation_views
from .models import (
    AttendanceDayRecord,
    CompensationLedger,
    Department,
    HolidayWorkClaim,
    Notification,
    OvertimeRecord,
)
from .tests_ot_claims_v2 import DEC2, MON16, MON23, THU19, THU26, WED4, OtV2Base

OCT19 = date(2026, 10, 19)  # before the cut (1 Nov in these fixtures): the older Assign -> Relaxation rules
OCT21 = date(2026, 10, 21)
ASSIGN = "/api/compensation/ot/assign"


class Type2Base(OtV2Base):
    def legacy_assign(self, records, mode="relaxation", **extra):
        with self.captureOnCommitCallbacks(execute=True):
            return self.client.post(
                ASSIGN, {"records": records, "mode": mode, **extra}, content_type="application/json", **self.hr
            )

    def worked_ot(self, d, suggested):
        """A Type 2 record of `d` backed by punches (the approval works the day and its OT row out again): until 23:30."""
        self.worked(d, time(23, 30))
        return self.shift_ot(d, suggested=suggested)

    def relaxed(self, d) -> AttendanceDayRecord | None:
        return AttendanceDayRecord.objects.filter(employee=self.emp, date=d, compensation_kind="relaxation").first()

    def ledger(self, claim_id) -> dict:
        return {e.entry_type: e for e in CompensationLedger.objects.filter(claim_id=claim_id)}


class HrAssignSourceTests(Type2Base):
    """POST compensation/ot/assign with a `source`."""

    def test_sent_to_the_head_then_hr_and_given_only_at_hrs_approval(self):
        ot = self.worked_ot(MON23, "0.75")  # 360 min after claims_from: 0.75 by the quarters rule
        res = self.assign(f"overtime:{ot.id}", DEC2)
        self.assertEqual(res.status_code, 201, res.content)
        body = res.json()
        self.assertEqual(
            (body["applied"], body["sent"], body["stage"], body["hodName"], body["approvalPath"]),
            (False, True, "hod", "Boss OTVB", "Department Head, then HR"),
        )
        self.assertTrue(
            body["message"].startswith("Sent to Boss OTVB for approval, then HR: 0.75 shift"), body["message"]
        )
        self.assertIn("only after both approve", body["message"])
        self.assertNotIn("Applied", body["message"])
        claim = body["claim"]
        self.assertEqual(
            (claim["status"], claim["stage"], claim["hrStep"], claim["raisedByRole"], claim["useDate"]),
            ("pending", "hod", True, "hr", DEC2.isoformat()),
        )
        stored = HolidayWorkClaim.objects.get(pk=claim["id"])
        # HR raising it is not the HR approval: the trail starts empty, nobody reviewed it
        self.assertEqual((stored.approval_trail, stored.reviewed_by), ([], None))
        # nothing given yet
        self.assertEqual(self.ledger(stored.pk), {})
        ot.refresh_from_db()
        self.assertEqual(ot.status, OvertimeRecord.STATUS_DETECTED)
        # the head was told (phone notice), the employee too (HR raised it for them), never "applied"
        self.assertTrue(Notification.objects.filter(employee=self.boss, source="approval_waiting").exists())
        raised = Notification.objects.get(employee=self.emp, dedupe_key=f"claim:{stored.pk}:raised")
        self.assertIn("Department Head, then HR", raised.message)
        self.assertFalse(Notification.objects.filter(dedupe_key=f"claim:{stored.pk}:assigned").exists())

        # HR cannot take the HR step before the Department Head
        early = self.hr_decide(stored.pk)
        self.assertEqual((early.status_code, early.json()["code"]), (400, "not_your_turn"))
        self.assertEqual(self.ledger(stored.pk), {})

        self.assertEqual(self.hod_decide(stored.pk).status_code, 200)
        stored.refresh_from_db()
        self.assertEqual(stored.status, "pending")
        self.assertEqual(self.ledger(stored.pk), {})
        item = next(
            i
            for i in self.client.get("/api/compensation/ot/balance", {"employeeId": self.emp.id}, **self.hr).json()[
                "shift"
            ]["items"]
            if i["recordId"] == ot.id
        )
        self.assertEqual(item["status"], "pending_hr")

        self.assertEqual(self.hr_decide(stored.pk).status_code, 200)
        stored.refresh_from_db()
        self.assertEqual(stored.status, "approved")
        self.assertEqual([e["role"] for e in stored.approval_trail], ["hod", "hr"])
        entries = self.ledger(stored.pk)
        self.assertEqual(
            (entries["credit"].shifts, entries["debit"].shifts, entries["debit"].date),
            (Decimal("0.75"), Decimal("0.75"), DEC2),
        )
        ot.refresh_from_db()
        self.assertEqual((ot.status, ot.compensation_type), ("announced", "relaxation"))

    def test_a_rejection_at_either_step_gives_nothing(self):
        ot = self.worked_ot(MON23, "0.75")
        first = self.assign(f"overtime:{ot.id}", DEC2).json()["claim"]["id"]
        self.assertEqual(self.hod_decide(first, "rejected").status_code, 200)
        self.assertEqual(self.ledger(first), {})
        second = self.assign(f"overtime:{ot.id}", DEC2)
        self.assertEqual(second.status_code, 201, second.content)
        cid = second.json()["claim"]["id"]
        self.assertEqual(self.hod_decide(cid).status_code, 200)
        self.assertEqual(self.hr_decide(cid, "rejected").status_code, 200)
        self.assertEqual(self.ledger(cid), {})
        ot.refresh_from_db()
        self.assertEqual(ot.status, OvertimeRecord.STATUS_DETECTED)

    def test_no_department_head_is_refused_and_nothing_is_saved(self):
        lonely = self.new_staff("OTVL", department=Department.objects.create(name="OTV Lonely"))
        ot = self.shift_ot(MON23, emp=lonely)
        res = self.assign(f"overtime:{ot.id}", DEC2, emp=lonely)
        self.assertEqual((res.status_code, res.json()["code"]), (409, "no_hod"))
        self.assertIn("no Department Head", res.json()["error"])
        self.assertFalse(HolidayWorkClaim.objects.filter(employee=lonely).exists())

    def test_the_workflow_switched_off_refuses_hr_too(self):
        ot = self.shift_ot(MON23)
        approval.save_config("compensation_placement", enabled=False)
        res = self.assign(f"overtime:{ot.id}", DEC2)
        self.assertEqual((res.status_code, res.json()["code"]), (403, "switched_off"))
        self.assertIn("Approval Workflow Control", res.json()["error"])
        self.assertFalse(HolidayWorkClaim.objects.exists())
        balance = self.client.get("/api/compensation/ot/balance", {"employeeId": self.emp.id}, **self.hr).json()
        item = next(i for i in balance["shift"]["items"] if i["recordId"] == ot.id)
        self.assertFalse(item["canClaim"])
        # Type 1 needs no workflow for HR: it still applies at once
        record = self.allowance(MON16)
        self.arrive(MON23, time(8, 55))
        self.assertEqual(self.assign(f"allowance:{record.id}", MON23).status_code, 201)

    def test_type1_is_unchanged_applied_at_once(self):
        record = self.allowance(MON16)
        self.arrive(MON23, time(8, 55))
        res = self.assign(f"allowance:{record.id}", MON23)
        self.assertEqual(res.status_code, 201, res.content)
        body = res.json()
        self.assertEqual(
            (body["applied"], body["sent"], body["stage"], body["hodName"], body["approvalPath"]),
            (True, False, None, None, "HR (applies at once)"),
        )
        self.assertTrue(body["message"].startswith("Applied:"))
        self.assertEqual(body["claim"]["status"], "approved")
        stored = AttendanceDayRecord.objects.get(employee=self.emp, date=MON23)
        self.assertEqual((stored.is_late, stored.compensation_kind), (False, "ot_allowance"))


class LegacyAssignBodyTests(Type2Base):
    """POST compensation/ot/assign {records, mode} (the older Type 2 Assign) and POST compensation/ot/announce."""

    def test_relaxation_of_a_chosen_date_record_is_sent_whole(self):
        ot = self.worked_ot(WED4, "0.50")  # 1-18 Nov: under the chosen-date rules although before claims_from
        self.rec(THU19)  # absent
        partial = self.legacy_assign(
            [{"employeeId": self.emp.id, "date": WED4.isoformat(), "claimDate": "2026-11-19"}], shifts=0.25
        )
        self.assertEqual((partial.status_code, partial.json()["code"]), (400, "whole_value"))
        res = self.legacy_assign([{"employeeId": self.emp.id, "date": WED4.isoformat(), "claimDate": "2026-11-19"}])
        self.assertEqual(res.status_code, 200, res.content)
        body = res.json()
        self.assertEqual((body["assigned"], body["results"], body["sent"]), (0, [], 1))
        sent = body["sentClaims"][0]
        self.assertEqual(
            (sent["stage"], sent["hodName"], sent["applied"], sent["useDate"], sent["shifts"]),
            ("hod", "Boss OTVB", False, THU19.isoformat(), 0.5),
        )
        self.assertTrue(body["message"].startswith("Sent to Boss OTVB for approval, then HR"))
        claim = HolidayWorkClaim.objects.get(pk=sent["claimId"])
        self.assertEqual(
            (claim.kind, claim.hr_step, claim.status, claim.approval_trail), ("ot_shift", True, "pending", [])
        )
        ot.refresh_from_db()
        self.assertEqual((ot.status, ot.claim_date), ("detected", None))
        self.assertIsNone(self.relaxed(THU19))
        self.assertEqual(self.hod_decide(claim.pk).status_code, 200)
        self.assertIsNone(self.relaxed(THU19))
        self.assertEqual(self.hr_decide(claim.pk).status_code, 200)
        day = self.relaxed(THU19)
        self.assertIsNotNone(day)
        self.assertEqual(day.shifts_earned, Decimal("0.50"))

    def test_relaxation_of_a_record_before_the_cut_is_sent(self):
        ot = self.worked_ot(OCT19, "0.50")
        self.rec(OCT21)  # absent
        res = self.legacy_assign(
            [{"employeeId": self.emp.id, "date": OCT19.isoformat(), "claimDate": OCT21.isoformat()}]
        )
        self.assertEqual(res.status_code, 200, res.content)
        body = res.json()
        self.assertEqual((body["assigned"], body["sent"]), (0, 1))
        claim = HolidayWorkClaim.objects.get(pk=body["sentClaims"][0]["claimId"])
        self.assertEqual(
            (claim.kind, claim.hr_step, claim.use_date, claim.use_shifts, claim.raised_by_role),
            ("ot_shift", True, OCT21, Decimal("0.50"), "hr"),
        )
        self.assertIsNone(self.relaxed(OCT21))
        early = self.hr_decide(claim.pk)
        self.assertEqual(early.json()["code"], "not_your_turn")
        self.assertEqual(self.hod_decide(claim.pk).status_code, 200)
        self.assertIsNone(self.relaxed(OCT21))
        self.assertEqual(self.hr_decide(claim.pk).status_code, 200)
        self.assertEqual(self.relaxed(OCT21).shifts_earned, Decimal("0.50"))
        ot.refresh_from_db()
        self.assertEqual((ot.status, ot.compensation_type), ("announced", "relaxation"))

    def test_relaxation_without_a_department_head_is_refused(self):
        lonely = self.new_staff("OTVL", department=Department.objects.create(name="OTV Lonely"))
        self.worked(WED4, time(23, 30), emp=lonely)
        self.shift_ot(WED4, emp=lonely, suggested="0.50")
        res = self.legacy_assign([{"employeeId": lonely.id, "date": WED4.isoformat(), "claimDate": "2026-11-19"}])
        self.assertEqual((res.status_code, res.json()["code"]), (409, "no_hod"))
        self.assertFalse(HolidayWorkClaim.objects.exists())

    def test_pay_is_unchanged(self):
        ot = self.shift_ot(MON23)
        res = self.legacy_assign([{"employeeId": self.emp.id, "date": MON23.isoformat(), "shifts": 0.75}], mode="pay")
        self.assertEqual(res.status_code, 200, res.content)
        body = res.json()
        self.assertEqual((body["assigned"], body["sent"], body["results"][0]["compensationType"]), (1, 0, "pay"))
        ot.refresh_from_db()
        self.assertEqual((ot.status, ot.compensation_type, ot.shifts), ("announced", "pay", Decimal("0.75")))
        self.assertFalse(HolidayWorkClaim.objects.exists())

    def test_announce_never_gives_a_type2_relaxation(self):
        ot = self.shift_ot(WED4)
        with self.captureOnCommitCallbacks(execute=True):
            res = self.client.post(
                "/api/compensation/ot/announce",
                {"records": [{"employeeId": self.emp.id, "date": WED4.isoformat()}], "compensationType": "relaxation"},
                content_type="application/json",
                **self.hr,
            )
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual((res.json()["announced"], res.json()["skipped"][0]["code"]), (0, "approval_required"))
        self.assertFalse(CompensationLedger.objects.exists())
        ot.refresh_from_db()
        self.assertEqual(ot.status, OvertimeRecord.STATUS_DETECTED)


class HrScreensTests(Type2Base):
    """What the HRMS reads to say "Sent to <head>, then HR" before and after."""

    def test_the_balance_and_the_ot_list_say_how_an_assignment_goes(self):
        ot = self.shift_ot(MON23)
        record = self.allowance(MON16)
        body = self.client.get("/api/compensation/ot/balance", {"employeeId": self.emp.id}, **self.hr).json()
        self.assertEqual((body["allowance"]["assignMode"], body["shift"]["assignMode"]), ("apply", "send"))
        self.assertEqual(
            (body["hod"]["name"], body["hod"]["canApprove"], body["hod"]["problem"]), ("Boss OTVB", True, None)
        )
        records = list(OvertimeRecord.objects.filter(pk__in=[ot.pk, record.pk]).select_related("employee"))
        info = compensation_views._ot_claim_info(records, self.config, date(2026, 11, 25))
        rows = {r.pk: compensation_views._ot_dict(r, None, {}, info.get(r.pk)) for r in records}
        self.assertEqual((rows[ot.pk]["assignMode"], rows[record.pk]["assignMode"]), ("send", "apply"))
        self.assertTrue(rows[ot.pk]["canAssignDate"])

    def test_the_calendar_of_a_type2_value_does_not_say_applies_at_once(self):
        ot = self.shift_ot(MON23)
        record = self.allowance(MON16)
        t2 = self.client.get(
            "/api/compensation/placements/calendar",
            {"employeeId": self.emp.id, "month": "2026-12", "source": f"overtime:{ot.id}"},
            **self.hr,
        ).json()
        self.assertEqual((t2["source"]["assignAtOnce"], t2["source"]["appliesAtOnce"]), (True, False))
        self.assertNotIn("applies at once", t2["approvalPath"])
        t1 = self.client.get(
            "/api/compensation/placements/calendar",
            {"employeeId": self.emp.id, "month": "2026-11", "source": f"allowance:{record.id}"},
            **self.hr,
        ).json()
        self.assertEqual((t1["source"]["appliesAtOnce"], t1["approvalPath"]), (True, "HR (applies at once)"))

    def test_a_placement_from_an_overtime_source_still_needs_both(self):
        ot = self.worked_ot(MON23, "0.75")
        with self.captureOnCommitCallbacks(execute=True):
            res = self.client.post(
                "/api/compensation/placements",
                {
                    "employeeId": self.emp.id,
                    "source": {"type": "overtime", "id": ot.id},
                    "useDate": "2026-12-02",
                    "shifts": 0.75,
                },
                content_type="application/json",
                **self.hr,
            )
        self.assertEqual(res.status_code, 201, res.content)
        cid = res.json()["claim"]["id"]
        self.assertEqual(HolidayWorkClaim.objects.get(pk=cid).status, "pending")
        self.assertEqual(self.hr_decide(cid).json()["code"], "not_your_turn")
        self.assertEqual(self.ledger(cid), {})
        self.assertEqual(self.hod_decide(cid).status_code, 200)
        self.assertEqual(self.ledger(cid), {})
        self.assertEqual(self.hr_decide(cid).status_code, 200)
        self.assertEqual(self.ledger(cid)["debit"].date, DEC2)


class DatelessCreditTests(Type2Base):
    """A dateless ot_shift credit (decided by the Department Head alone, then the balance) is never raised any more for a
    record under the chosen-date rules (2026-12-02): the employee, older app builds and HR's "Claim for employee" alike.
    What was raised before keeps working; use_balance is unchanged."""

    def post_employee_claim(self, body):
        with self.captureOnCommitCallbacks(execute=True):
            return self.client.post(
                "/api/employee/compensation/claims", body, content_type="application/json", **self.me
            )

    def test_the_employee_cannot_raise_one(self):
        ot = self.worked_ot(MON23, "0.75")
        res = self.post_employee_claim(
            {"kind": "ot_shift", "date": MON23.isoformat(), "overtimeRecordId": ot.id, "reason": "Stayed late"}
        )
        self.assertEqual(res.status_code, 400, res.content)
        self.assertEqual(
            res.json(),
            {
                "error": (
                    "OT shift compensation is placed on a chosen day: find Monday 23 Nov 2026 under Claims > OT shift "
                    "(Type 2), choose the day and send it — your Department Head, then HR, approve it."
                ),
                "code": "use_ot_shift_claims",
            },
        )
        self.assertFalse(HolidayWorkClaim.objects.exists())
        # the chosen-date claim of the same record still goes: the Department Head, then HR
        res = self.post_claim(f"overtime:{ot.id}", DEC2)
        self.assertEqual(res.status_code, 201, res.content)
        self.assertTrue(res.json()["claim"]["hrStep"])

    def test_an_older_app_build_body_is_refused_too(self):
        ot = self.worked_ot(MON23, "0.75")
        for body in (
            # the mobile app's snake_case body, with the shifts the old dialog sent
            {"kind": "ot_shift", "date": MON23.isoformat(), "overtime_record_id": ot.id, "shifts": "0.75"},
            # no record named: it is found by its date
            {"kind": "ot_shift", "date": MON23.isoformat(), "reason": "Extra hours"},
        ):
            res = self.post_employee_claim(body)
            self.assertEqual((res.status_code, res.json()["code"]), (400, "use_ot_shift_claims"), body)
        self.assertFalse(HolidayWorkClaim.objects.exists())

    def test_hr_claim_for_employee_is_refused(self):
        ot = self.worked_ot(MON23, "0.75")
        with self.captureOnCommitCallbacks(execute=True):
            res = self.client.post(
                "/api/compensation/claims",
                {
                    "kind": "ot_shift",
                    "date": MON23.isoformat(),
                    "reason": "Stayed for the shipment",
                    "items": [{"employeeId": self.emp.id, "overtimeRecordId": ot.id, "shifts": 0.75}],
                },
                content_type="application/json",
                **self.hr,
            )
        self.assertEqual((res.status_code, res.json()["code"]), (400, "use_ot_shift_claims"), res.content)
        self.assertEqual(
            res.json()["error"],
            "OT shift compensation is placed on a chosen day: use Choose date for the overtime of Monday 23 Nov 2026 "
            "(Compensation > OT Detection > Type 2) and send it — the employee's Department Head, then HR, approve it.",
        )
        self.assertFalse(HolidayWorkClaim.objects.exists())

    def test_the_old_list_item_points_to_the_type2_section(self):
        ot = self.worked_ot(MON23, "0.75")
        body = self.client.get("/api/employee/compensation", **self.me).json()
        item = next(i for i in body["items"] if i["key"] == f"ot-{ot.id}")
        self.assertEqual(
            (item["status"], item["claimable"], item["claimKind"], item["claimIn"], item["statusLabel"]),
            ("available", False, "ot_shift", "ot_shift", "Claim it under OT shift (Type 2)"),
        )
        self.assertIn("Claims > OT shift (Type 2)", item["claimMessage"])
        self.assertEqual(item["suggestedShifts"], 0.75)
        # the Type 2 section offers it
        shift = next(i for i in self.items()["shift"]["items"] if i["recordId"] == ot.id)
        self.assertTrue(shift["canClaim"])

    def test_the_hr_ot_list_row_points_to_choose_date(self):
        ot = self.worked_ot(MON23, "0.75")
        records = list(OvertimeRecord.objects.filter(pk=ot.pk).select_related("employee"))
        info = compensation_views._ot_claim_info(records, self.config, date(2026, 11, 25))
        row = compensation_views._ot_dict(records[0], None, {}, info.get(ot.pk))
        self.assertEqual(
            (row["claimable"], row["claimIn"], row["canAssignDate"], row["assignMode"]),
            (False, "choose_date", True, "send"),
        )
        self.assertIn("use Choose date", row["claimProblem"])

    def test_an_existing_dateless_credit_is_unchanged(self):
        ot = self.worked_ot(MON23, "0.75")
        # raised before 2026-12-02: still decided by the Department Head and credited to the balance
        old = HolidayWorkClaim.objects.create(
            employee=self.emp,
            kind=HolidayWorkClaim.KIND_OT_SHIFT,
            work_date=MON23,
            overtime_record=ot,
            shifts=Decimal("0.75"),
            status=HolidayWorkClaim.STATUS_PENDING,
            raised_by_role="employee",
            requested_by="Asha OTV1",
            approval_trail=[],
        )
        self.assertEqual(self.hod_decide(old.pk).status_code, 200)
        old.refresh_from_db()
        self.assertEqual(old.status, "approved")
        self.assertEqual(self.ledger(old.pk)["credit"].shifts, Decimal("0.75"))
        # ... and the balance it made is still used the usual way (use_balance)
        with self.captureOnCommitCallbacks(execute=True):
            res = self.client.post(
                "/api/employee/compensation/use",
                {"date": THU26.isoformat(), "shifts": "0.50", "reason": "Family function"},
                content_type="application/json",
                **self.me,
            )
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual((res.json()["kind"], res.json()["status"]), ("use_balance", "pending"))
