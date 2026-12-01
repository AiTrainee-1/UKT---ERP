"""The employee's own attendance calendar: On-Duty days + every request of a day (owner brief 2026-12-02).

Pinned here:
  * GET /api/employee/attendance/day?date= - employee token only (HR 403 employee_only, none 401), own data only, 400
    bad_date, today when left out; the exact keys of the On-Duty block and of a request (the contract both apps code
    against), every request kind with its date rule, status words, stage and a notification-style target;
  * the month rows of GET /api/attendance/employee/<pk> carry onDuty (latest non-rejected session of the day) and
    requestCount, and requestCount is exactly the number of requests the day endpoint lists, every day of the month;
  * a fixed number of queries for both, whatever the number of requests.

Run: DATABASE_URL= DB_NAME=uktex_daydetail python manage.py test api.tests_employee_day_detail
"""

from datetime import date, datetime, time
from decimal import Decimal

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext

from . import approval_workflow as approval
from .clock import FACTORY_TZ, ist_today
from .employee_day_detail import day_detail, month_marks
from .hr_edit_marks import REVERTED_COMMENT, SUPERSEDED_COMMENT
from .models import (
    AttendanceOverrideRequest,
    BirthdayCompensationUse,
    Branch,
    CasualLeaveRequest,
    Department,
    Designation,
    DutyTrack,
    DutyTrackSegment,
    Employee,
    EmployeePermission,
    EmployeeShiftAssignment,
    HolidayWorkClaim,
    HRUser,
    LeaveRequest,
    MissingPunchRequest,
    OnDutyOvertimePunch,
    OnDutyPunchVerification,
    OnDutySession,
    OutpassRequest,
    ResignationRequest,
    ShiftTemplate,
)
from .notification_targets import KINDS as TARGET_KINDS
from .tests_geo_tracking_support import employee_headers, hr_headers

URL = "/api/employee/attendance/day"
OD_KEYS = {
    "sessionId",
    "status",
    "statusLabel",
    "stage",
    "purpose",
    "destination",
    "timings",
    "approval",
    "punches",
    "journey",
    "target",
}
REQUEST_KEYS = {
    "key",
    "kind",
    "kindLabel",
    "id",
    "title",
    "details",
    "status",
    "statusLabel",
    "stage",
    "submittedAt",
    "decidedAt",
    "remarks",
    "compDetail",
    "target",
    "reason",
}
TARGET_KEYS = {"kind", "id", "date", "role", "category", "label"}
PUNCH_KEYS = {"time", "type", "status", "statusLabel", "place", "lat", "lng", "photo", "date", "number"}


def ist(d: date, hh: int, mm: int = 0) -> datetime:
    return datetime.combine(d, time(hh, mm), tzinfo=FACTORY_TZ)


def made_on(obj, when: datetime):
    type(obj).objects.filter(pk=obj.pk).update(created_at=when)
    obj.refresh_from_db()
    return obj


class _World(TestCase):
    """Asha (staff) has an October 2026 full of requests; Bala (same branch) has one of his own on Asha's days; Pavi is a
    production employee."""

    def setUp(self):
        super().setUp()
        approval.clear_cache()
        self.addCleanup(approval.clear_cache)
        self.north = Branch.objects.create(name="North", code="DD-N")
        self.sewing = Department.objects.create(name="Sewing", branch=self.north)
        self.tailor = Designation.objects.create(title="Tailor")
        self.asha = self.emp("DD1", "Asha")
        self.bala = self.emp("DD2", "Bala")
        self.pavi = self.emp("DD3", "Pavi", employment_type="production")
        self.hr = HRUser.objects.create(username="dd_admin", password_hash="x", is_super_admin=True)
        shift = ShiftTemplate.objects.create(name="General", start_time=time(9, 0), end_time=time(18, 0))
        EmployeeShiftAssignment.objects.create(employee=self.asha, shift=shift, effective_from=date(2026, 1, 1))

        # Wed 14 Oct: an On-Duty day (approved, done) with a recorded route, a stop, two punches and an OT punch, plus a
        # rejected request made earlier that morning
        self.oct14 = date(2026, 10, 14)
        self.rejected_od = self.session(self.asha, self.oct14, 8, status="rejected")
        OnDutySession.objects.filter(pk=self.rejected_od.pk).update(
            hod_reviewed_by="Suresh Test",
            approval_trail=[
                {"role": "hod", "decision": "rejected", "by": "Suresh Test", "at": "2026-10-14T08:30:00+05:30",
                 "comment": "Not today"},
            ],
        )  # fmt: skip
        self.od = self.session(self.asha, self.oct14, 10, status="completed", ended=16)
        OnDutySession.objects.filter(pk=self.od.pk).update(
            approval_trail=[
                {"role": "hod", "decision": "approved", "by": "Suresh Test", "at": "2026-10-14T10:20:00+05:30"},
                {"role": "hr", "decision": "approved", "by": "Meena", "at": "2026-10-14T11:00:00+05:30",
                 "comment": "Fine"},
            ],
        )  # fmt: skip
        self.od.refresh_from_db()
        self.punch_in = self.od_punch(self.od, time(10, 30, 15), "IN", 1, "approved")
        self.punch_out = self.od_punch(self.od, time(15, 50), "OUT", 2, "pending")
        OnDutyOvertimePunch.objects.create(
            session=self.od,
            employee=self.asha,
            sequence=1,
            punch_date=self.oct14,
            punch_time=time(17, 40),
            latitude=Decimal("11.200000"),
            longitude=Decimal("77.400000"),
            photo="on_duty_overtime_punches/x.jpg",
            status="approved",
        )
        self.track = DutyTrack.objects.create(
            session=self.od,
            employee=self.asha,
            branch=self.north,
            started_at=ist(self.oct14, 10, 5),
            status=DutyTrack.STATUS_ENDED,
            ended_at=ist(self.oct14, 16, 0),
            end_reason=DutyTrack.END_MANUAL,
            state=DutyTrack.STATE_ENDED,
            state_since=ist(self.oct14, 10, 5),
            distance_m=12340,
            points_count=87,
        )
        DutyTrackSegment.objects.create(
            track=self.track,
            seq_no=1,
            kind="stop",
            started_at=ist(self.oct14, 10, 20),
            ended_at=ist(self.oct14, 11, 5),
            duration_s=2700,
            center_lat=Decimal("11.108400"),
            center_lng=Decimal("77.341000"),
            address="Client Mill, Tiruppur",
        )
        # an outpass asked for on 14 Oct, and the gate pass the On-Duty raised by itself (not a request of its own)
        self.outpass = made_on(
            OutpassRequest.objects.create(
                employee=self.asha, destination="Bank", reason="Cash deposit", pass_type="personal", approval_trail=[]
            ),
            ist(self.oct14, 9, 15),
        )
        made_on(
            OutpassRequest.objects.create(
                employee=self.asha,
                destination="Client Mill",
                reason="On-Duty",
                source=OutpassRequest.SOURCE_ON_DUTY,
                on_duty_session=self.od,
                status="approved",
            ),
            ist(self.oct14, 10, 0),
        )
        # Thu 15 - Fri 16 Oct: approved sick leave; Bala's own leave on the 15th
        self.leave = made_on(
            LeaveRequest.objects.create(
                employee=self.asha,
                type="sick",
                start_date="2026-10-15",
                end_date="2026-10-16",
                total_days=2,
                reason="Fever",
                reason_category="sick",
                status="approved",
                approval_trail=[
                    {"role": "hod", "decision": "approved", "by": "Suresh Test", "at": "2026-10-10T09:00:00+05:30",
                     "comment": "Get well"},
                ],
            ),
            ist(date(2026, 10, 9), 18),
        )  # fmt: skip
        LeaveRequest.objects.create(
            employee=self.bala, type="casual", start_date="2026-10-15", end_date="2026-10-15", approval_trail=[]
        )
        # Mon 12 Oct: a Morning Late-In permission waiting; a missing punch waiting; an HR edit waiting for the head
        self.oct12 = date(2026, 10, 12)
        self.permission = EmployeePermission.objects.create(
            employee=self.asha,
            date=self.oct12,
            permission_time=time(9, 0),
            type=EmployeePermission.TYPE_MORNING_LATE_IN,
            reason="Bank",
            approval_trail=[],
        )
        self.missing = MissingPunchRequest.objects.create(
            employee=self.asha,
            date=self.oct12,
            punch_time=time(18, 0),
            punch_type="OUT",
            punch_slot="evening_out",
            reason="Forgot",
            approval_trail=[],
        )
        self.edit_waiting = AttendanceOverrideRequest.objects.create(
            employee=self.asha,
            date=self.oct12,
            previous_values={"status": "absent", "shiftsEarned": 0},
            requested_values={"status": "present", "shiftsEarned": 1},
            requested_by="Meena",
            reason="Device down",
            approval_trail=[],
        )
        # Tue 20 Oct: a Casual Leave (first half) approved
        self.cl = CasualLeaveRequest.objects.create(
            employee=self.asha,
            date=date(2026, 10, 20),
            portion="first_half",
            reason="Family",
            status="approved",
            approval_trail=[],
        )
        # Sun 18 Oct worked: a Sunday-work claim placed at once on Mon 19 Oct (it shows on both days)
        self.claim = HolidayWorkClaim.objects.create(
            employee=self.asha,
            work_date=date(2026, 10, 18),
            shifts=Decimal("1.00"),
            use_date=date(2026, 10, 19),
            use_shifts=Decimal("1.00"),
            raised_by_role="employee",
            requested_by="Asha Test",
            reason="Sunday dispatch",
            approval_trail=[],
        )
        # Wed 21 Oct: Birthday Compensation withdrawn; Thu 22: three HR edits (applied, withdrawn, replaced)
        self.use = BirthdayCompensationUse.objects.create(
            employee=self.asha,
            birthday=date(2026, 10, 5),
            use_date=date(2026, 10, 21),
            portion="full",
            days=Decimal("1.00"),
            status="withdrawn",
            raised_by_role="employee",
            requested_by="Asha Test",
            withdrawn_by="Asha Test",
            withdrawn_at=ist(date(2026, 10, 20), 9),
        )
        self.oct22 = date(2026, 10, 22)
        self.applied = self.hr_edit(self.oct22, "approved", trail=[
            {"role": "hod", "decision": "approved", "by": "Suresh Test", "at": "2026-10-23T09:00:00+05:30"},
            {"role": "hr", "decision": "approved", "by": "Meena", "at": "2026-10-23T10:00:00+05:30"},
        ])  # fmt: skip
        self.reverted = self.hr_edit(self.oct22, "rejected", comment=REVERTED_COMMENT)
        self.replaced = self.hr_edit(self.oct22, "rejected", comment=SUPERSEDED_COMMENT)
        # Fri 30 Oct: the last working day of a resignation waiting for HR (the head approved)
        self.resignation = ResignationRequest.objects.create(
            employee=self.asha,
            reason="Moving away",
            last_working_date=date(2026, 10, 30),
            status="dept_approved",
            approval_trail=[
                {"role": "hod", "decision": "approved", "by": "Suresh Test", "at": "2026-10-02T09:00:00+05:30"},
            ],
        )

    # ── builders ──────────────────────────────────────────────────────────────

    def emp(self, code, first, employment_type="staff"):
        return Employee.objects.create(
            employee_code=code,
            first_name=first,
            last_name="Test",
            status="active",
            employment_type=employment_type,
            department=self.sewing,
            designation=self.tailor,
            branch=self.north,
        )

    @staticmethod
    def session(emp, d, hh, *, status, ended=None):
        s = OnDutySession.objects.create(
            employee=emp, destination="Client Mill", branch=emp.branch, status=status, approval_trail=[]
        )
        OnDutySession.objects.filter(pk=s.pk).update(
            created_at=ist(d, hh),
            started_at=ist(d, hh) if status in ("active", "completed") else None,
            employee_ended_at=ist(d, ended) if ended else None,
        )
        s.refresh_from_db()
        return s

    def od_punch(self, session, t, kind, n, status):
        return OnDutyPunchVerification.objects.create(
            session=session,
            employee=session.employee,
            punch_date=self.oct14,
            punch_time=t,
            punch_type=kind,
            punch_number=n,
            latitude=Decimal("11.108500"),
            longitude=Decimal("77.341100"),
            photo="on_duty_punch_verifications/x.jpg",
            status=status,
        )

    def hr_edit(self, d, status, *, comment=None, trail=None):
        return AttendanceOverrideRequest.objects.create(
            employee=self.asha,
            date=d,
            previous_values={"status": "absent", "shiftsEarned": 0},
            requested_values={"status": "present", "shiftsEarned": 1},
            requested_by="Meena",
            reason="Punch missed",
            status=status,
            review_comment=comment,
            approval_trail=trail if trail is not None else [],
        )

    # ── calls ─────────────────────────────────────────────────────────────────

    def day(self, d, emp=None):
        r = self.client.get(URL, {"date": d.isoformat()}, **employee_headers(emp or self.asha))
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()

    def by_key(self, body):
        return {i["key"]: i for i in body["requests"]}


class AccessTests(_World):
    def test_only_an_employee_token(self):
        self.assertEqual(self.client.get(URL).status_code, 401)
        r = self.client.get(URL, {"date": "2026-10-14"}, **hr_headers(self.hr))
        self.assertEqual((r.status_code, r.json()["code"]), (403, "employee_only"))

    def test_a_bad_date_is_400(self):
        for raw in ("2026-13-01", "yesterday", "2026-1-5", "1999-12-31"):
            r = self.client.get(URL, {"date": raw}, **employee_headers(self.asha))
            self.assertEqual((r.status_code, r.json()["code"]), (400, "bad_date"), raw)

    def test_today_when_no_date(self):
        r = self.client.get(URL, **employee_headers(self.asha))
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["date"], ist_today().isoformat())

    def test_own_data_only(self):
        body = self.day(date(2026, 10, 15), self.bala)
        self.assertEqual([i["kind"] for i in body["requests"]], ["leave"])
        self.assertEqual(body["onDuty"], [])
        self.assertEqual(len(self.day(self.oct14, self.bala)["requests"]), 0)


class OnDutyBlockTests(_World):
    def test_every_session_of_the_day_newest_first_rejected_included(self):
        body = self.day(self.oct14)
        self.assertEqual(body["date"], "2026-10-14")
        self.assertEqual(body["label"], "Wed, 14 Oct 2026")
        self.assertEqual([b["sessionId"] for b in body["onDuty"]], [self.od.id, self.rejected_od.id])
        for block in body["onDuty"]:
            self.assertEqual(set(block), OD_KEYS)

    def test_the_approved_session(self):
        block = self.day(self.oct14)["onDuty"][0]
        self.assertEqual((block["status"], block["statusLabel"], block["stage"]), ("completed", "Completed", None))
        self.assertIsNone(block["purpose"])
        self.assertEqual(block["destination"], "Client Mill")
        self.assertEqual(
            block["timings"],
            {
                "requestedFrom": None,
                "requestedTo": None,
                "startedAt": "2026-10-14T10:00:00+05:30",
                "endedAt": "2026-10-14T16:00:00+05:30",
                "label": "10:00 - 16:00",
            },
        )
        trail = block["approval"]["trail"]
        self.assertEqual(
            [(e["role"], e["action"]) for e in trail],
            [("employee", "submitted"), ("hod", "approved"), ("hr", "approved")],
        )
        self.assertEqual(trail[0]["name"], "Asha Test")
        self.assertEqual(set(trail[0]), {"role", "roleLabel", "name", "action", "at", "comment"})
        self.assertEqual(trail[2]["roleLabel"], "HR")
        self.assertEqual(block["approval"]["decidedAt"], "2026-10-14T11:00:00+05:30")
        self.assertEqual(block["approval"]["remarks"], "Fine")
        self.assertEqual(block["journey"], {"id": self.track.pk, "available": True, "points": 87, "distanceKm": 12.34})
        self.assertEqual(
            block["target"],
            {
                "kind": "on_duty",
                "id": self.od.id,
                "date": "2026-10-14",
                "role": "self",
                "category": None,
                "label": "View On-Duty journey",
            },
        )

    def test_the_punches(self):
        punches = self.day(self.oct14)["onDuty"][0]["punches"]
        for p in punches:
            self.assertEqual(set(p), PUNCH_KEYS)
        self.assertEqual(
            [(p["time"], p["type"], p["status"], p["statusLabel"]) for p in punches],
            [
                ("10:30", "IN", "approved", "Approved"),
                ("15:50", "OUT", "pending", "Waiting for HR"),
                ("17:40", "OT", "approved", "Approved"),
            ],
        )
        self.assertEqual(punches[0]["place"], "Client Mill, Tiruppur")  # made at the recorded stop
        self.assertIsNone(punches[1]["place"])
        self.assertEqual((punches[0]["lat"], punches[0]["lng"], punches[0]["photo"]), (11.1085, 77.3411, True))

    def test_the_rejected_session(self):
        block = self.day(self.oct14)["onDuty"][1]
        self.assertEqual((block["status"], block["statusLabel"], block["stage"]), ("rejected", "Rejected", None))
        self.assertEqual(block["journey"], {"id": None, "available": False, "points": None, "distanceKm": None})
        self.assertEqual(block["timings"]["label"], "Started 08:00")
        self.assertEqual(block["approval"]["remarks"], "Not today")
        self.assertEqual(block["approval"]["trail"][-1]["action"], "rejected")

    def test_a_waiting_session_says_who_it_waits_for(self):
        s = self.session(self.asha, date(2026, 10, 27), 9, status="pending_hod")
        block = self.day(date(2026, 10, 27))["onDuty"][0]
        self.assertEqual(block["sessionId"], s.id)
        self.assertEqual((block["statusLabel"], block["stage"]), ("Pending", "Waiting for your Department Head"))
        self.assertIsNone(block["approval"]["decidedAt"])
        OnDutySession.objects.filter(pk=s.pk).update(
            status="pending_hr",
            approval_trail=[{"role": "hod", "decision": "approved", "by": "Suresh Test", "at": "2026-10-27T09:30:00"}],
        )
        self.assertEqual(self.day(date(2026, 10, 27))["onDuty"][0]["stage"], "Waiting for HR")


class RequestListTests(_World):
    def test_the_shape_and_the_target_of_every_row(self):
        days = [self.oct12, self.oct14, date(2026, 10, 15), date(2026, 10, 18), date(2026, 10, 19)]
        days += [date(2026, 10, 20), date(2026, 10, 21), self.oct22, date(2026, 10, 30)]
        kinds = set()
        for d in days:
            body = self.day(d)
            for item in body["requests"]:
                self.assertEqual(set(item), REQUEST_KEYS, item["key"])
                self.assertEqual(set(item["target"]), TARGET_KEYS, item["key"])
                self.assertIn(item["target"]["kind"], TARGET_KINDS)
                self.assertEqual(item["target"]["role"], "self")
                self.assertTrue(item["submittedAt"].endswith("+05:30"), item["key"])
                self.assertTrue(all(set(x) == {"label", "value"} for x in item["details"]))
                if item["status"] != "pending":
                    self.assertIsNone(item["stage"])
                kinds.add(item["kind"])
        self.assertEqual(
            kinds,
            {"leave", "casual_leave", "permission", "missing_punch", "on_duty", "compensation", "attendance_edit",
             "outpass", "resignation"},
        )  # fmt: skip

    def test_a_waiting_day(self):
        body = self.day(self.oct12)
        items = self.by_key(body)
        self.assertEqual(
            set(items),
            {f"permission-{self.permission.id}", f"missing_punch-{self.missing.id}", f"attendance_edit-{self.edit_waiting.id}"},
        )  # fmt: skip
        perm = items[f"permission-{self.permission.id}"]
        self.assertEqual(perm["title"], "Permission 09:00-10:00 (1 h)")
        self.assertEqual((perm["status"], perm["statusLabel"]), ("pending", "Pending"))
        self.assertEqual(perm["stage"], "Waiting for your Department Head or HR")
        self.assertIn({"label": "Type", "value": "Morning Late-In"}, perm["details"])
        self.assertEqual(
            perm["target"],
            {
                "kind": "permission",
                "id": self.permission.id,
                "date": "2026-10-12",
                "role": "self",
                "category": None,
                "label": "View permission request",
            },
        )
        missing = items[f"missing_punch-{self.missing.id}"]
        self.assertEqual(missing["title"], "Missing punch: OUT 18:00")
        self.assertEqual(missing["stage"], "Waiting for your Department Head")
        edit = items[f"attendance_edit-{self.edit_waiting.id}"]
        self.assertEqual(edit["title"], "Attendance edit: Absent -> Present")
        self.assertEqual(edit["stage"], "Waiting for your Department Head")
        self.assertEqual(edit["target"]["kind"], "my_requests")
        self.assertEqual(edit["target"]["category"], "attendance")
        self.assertEqual(body["counts"], {"total": 3, "pending": 3, "approved": 0, "rejected": 0})

    def test_the_on_duty_day(self):
        body = self.day(self.oct14)
        items = self.by_key(body)
        # both On-Duty requests and the outpass the employee asked for; the gate pass the On-Duty raised is not a request
        self.assertEqual(
            set(items), {f"on_duty-{self.od.id}", f"on_duty-{self.rejected_od.id}", f"outpass-{self.outpass.id}"}
        )
        self.assertEqual([i["key"] for i in body["requests"]][0], f"on_duty-{self.od.id}")  # newest first
        od = items[f"on_duty-{self.od.id}"]
        self.assertEqual(
            (od["title"], od["status"], od["statusLabel"]), ("On-Duty: Client Mill", "approved", "Completed")
        )
        self.assertIn({"label": "Punches", "value": "3 (2 approved, 1 waiting)"}, od["details"])
        self.assertEqual(od["target"]["kind"], "on_duty")
        self.assertEqual(od["decidedAt"], "2026-10-14T11:00:00+05:30")
        rejected = items[f"on_duty-{self.rejected_od.id}"]
        self.assertEqual((rejected["status"], rejected["remarks"]), ("rejected", "Not today"))
        outpass = items[f"outpass-{self.outpass.id}"]
        self.assertEqual(outpass["title"], "Outpass: Bank")
        self.assertEqual(outpass["stage"], "Waiting for your Department Head or HR")
        self.assertEqual(outpass["target"]["kind"], "outpass")
        self.assertEqual(body["counts"], {"total": 3, "pending": 1, "approved": 1, "rejected": 1})

    def test_a_leave_shows_on_every_day_it_covers(self):
        for d in (date(2026, 10, 15), date(2026, 10, 16)):
            item = self.by_key(self.day(d))[f"leave-{self.leave.id}"]
            self.assertEqual(item["title"], "Sick leave, 15-16 Oct (2 days)")
            self.assertEqual(item["target"]["date"], d.isoformat())
            self.assertIn({"label": "Reason type", "value": "Sick Leave"}, item["details"])
            self.assertEqual((item["status"], item["remarks"]), ("approved", "Get well"))
            self.assertEqual(item["decidedAt"], "2026-10-10T09:00:00+05:30")
        self.assertNotIn(f"leave-{self.leave.id}", self.by_key(self.day(date(2026, 10, 17))))

    def test_compensation_on_its_work_day_and_on_the_day_it_is_placed(self):
        for d, this_day in ((date(2026, 10, 18), "Earned on this day"), (date(2026, 10, 19), "Placed on this day")):
            item = self.by_key(self.day(d))[f"compensation-{self.claim.id}"]
            self.assertEqual(item["kind"], "compensation")
            self.assertEqual(item["details"][0], {"label": "This day", "value": this_day})
            self.assertEqual(item["compDetail"]["type"], "sunday_work")
            self.assertEqual(item["title"], "Sunday work, 1.00 shift")
            self.assertEqual((item["status"], item["stage"]), ("pending", "Waiting for your Department Head"))
            self.assertEqual(item["target"], {
                "kind": "compensation", "id": self.claim.id, "date": d.isoformat(), "role": "self",
                "category": None, "label": "View compensation",
            })  # fmt: skip

    def test_a_withdrawn_birthday_compensation(self):
        item = self.by_key(self.day(date(2026, 10, 21)))[f"birthday_compensation-{self.use.id}"]
        self.assertEqual(
            (item["kind"], item["status"], item["statusLabel"]), ("compensation", "withdrawn", "Withdrawn")
        )
        self.assertEqual(item["title"], "Birthday Compensation, full day")
        self.assertEqual(item["compDetail"]["type"], "birthday_compensation")
        self.assertEqual(item["target"]["category"], "birthday_compensation")

    def test_hr_edits_applied_withdrawn_and_replaced(self):
        body = self.day(self.oct22)
        items = self.by_key(body)
        self.assertEqual(
            (items[f"attendance_edit-{self.applied.id}"]["status"], items[f"attendance_edit-{self.applied.id}"]["statusLabel"]),
            ("applied", "Applied"),
        )  # fmt: skip
        self.assertEqual(items[f"attendance_edit-{self.applied.id}"]["decidedAt"], "2026-10-23T10:00:00+05:30")
        self.assertEqual(
            (items[f"attendance_edit-{self.reverted.id}"]["status"], items[f"attendance_edit-{self.reverted.id}"]["statusLabel"]),
            ("withdrawn", "Withdrawn by HR"),
        )  # fmt: skip
        self.assertEqual(items[f"attendance_edit-{self.replaced.id}"]["status"], "cancelled")
        # the HRMS's own closing notes ("Superseded by ...") are not shown as remarks
        self.assertIsNone(items[f"attendance_edit-{self.reverted.id}"]["remarks"])
        self.assertIsNone(items[f"attendance_edit-{self.replaced.id}"]["remarks"])
        self.assertEqual(body["counts"], {"total": 3, "pending": 0, "approved": 1, "rejected": 0})

    def test_casual_leave_and_resignation(self):
        cl = self.by_key(self.day(date(2026, 10, 20)))[f"casual_leave-{self.cl.id}"]
        self.assertEqual(cl["title"], "Casual Leave, 20 Oct (first half)")
        res = self.by_key(self.day(date(2026, 10, 30)))[f"resignation-{self.resignation.id}"]
        self.assertEqual((res["status"], res["stage"]), ("pending", "Waiting for HR"))
        self.assertEqual(res["title"], "Resignation, last working day 30 Oct 2026")
        self.assertEqual(res["target"]["kind"], "resignation")

    def test_a_day_with_nothing(self):
        body = self.day(date(2026, 10, 5))
        self.assertEqual((body["onDuty"], body["requests"]), ([], []))
        self.assertEqual(body["counts"], {"total": 0, "pending": 0, "approved": 0, "rejected": 0})

    def test_a_production_employee(self):
        self.session(self.pavi, self.oct14, 9, status="active")
        LeaveRequest.objects.create(
            employee=self.pavi, type="casual", start_date="2026-10-14", end_date="2026-10-14", approval_trail=[]
        )
        body = self.day(self.oct14, self.pavi)
        self.assertEqual(sorted(i["kind"] for i in body["requests"]), ["leave", "on_duty"])
        self.assertEqual(body["onDuty"][0]["statusLabel"], "Approved")


class MonthRowTests(_World):
    def month(self):
        r = self.client.get(
            f"/api/attendance/employee/{self.asha.id}", {"month": 10, "year": 2026}, **employee_headers(self.asha)
        )
        self.assertEqual(r.status_code, 200, r.content)
        return {row["date"]: row for row in r.json()["records"]}

    def test_every_row_has_on_duty_and_a_request_count(self):
        rows = self.month()
        self.assertEqual(len(rows), 31)
        for row in rows.values():
            self.assertIn("onDuty", row)
            self.assertIsInstance(row["requestCount"], int)
        self.assertEqual(
            rows["2026-10-14"]["onDuty"],
            {"sessionId": self.od.id, "status": "completed", "statusLabel": "Completed", "destination": "Client Mill"},
        )
        self.assertIsNone(rows["2026-10-13"]["onDuty"])
        self.assertEqual(rows["2026-10-05"]["requestCount"], 0)

    def test_the_count_is_the_day_list(self):
        rows = self.month()
        for iso, row in rows.items():
            listed = self.day(date.fromisoformat(iso))["counts"]["total"]
            self.assertEqual(row["requestCount"], listed, iso)

    def test_a_rejected_session_alone_gives_no_colour_and_the_latest_wins(self):
        d = date(2026, 10, 27)
        self.session(self.asha, d, 8, status="rejected")
        self.assertIsNone(self.month()["2026-10-27"]["onDuty"])
        early = self.session(self.asha, d, 9, status="pending_hr")
        self.assertEqual(self.month()["2026-10-27"]["onDuty"]["sessionId"], early.id)
        late = self.session(self.asha, d, 14, status="active")
        mark = self.month()["2026-10-27"]
        self.assertEqual(mark["onDuty"]["sessionId"], late.id)
        self.assertEqual(mark["onDuty"]["statusLabel"], "Approved")
        self.assertEqual(mark["requestCount"], 3)

    def test_an_hr_edit_on_duty_session_colours_its_day(self):
        # attendance_edit._create_on_duty_session moves created_at to the day it is for
        s = self.session(self.asha, date(2026, 10, 7), 9, status="completed", ended=18)
        self.assertEqual(self.month()["2026-10-07"]["onDuty"]["sessionId"], s.id)


class QueryCountTests(_World):
    def count(self, fn):
        with CaptureQueriesContext(connection) as ctx:
            fn()
        return len(ctx.captured_queries)

    def test_the_month_marks_are_one_query_per_source(self):
        first, last = date(2026, 10, 1), date(2026, 10, 31)
        before = self.count(lambda: month_marks(self.asha, first, last))
        for n in range(5):
            self.session(self.asha, date(2026, 10, 2 + n), 9, status="active")
            LeaveRequest.objects.create(
                employee=self.asha, start_date=f"2026-10-0{2 + n}", end_date="2026-10-09", approval_trail=[]
            )
            HolidayWorkClaim.objects.create(
                employee=self.asha, work_date=date(2026, 10, 2 + n), shifts=Decimal("0.50"), status="rejected"
            )
        self.assertEqual(self.count(lambda: month_marks(self.asha, first, last)), before)
        self.assertEqual(before, 10)

    def test_the_day_is_a_fixed_number_of_queries(self):
        approval.clear_cache()
        emp = Employee.objects.defer("photo_url").get(pk=self.asha.pk)
        before = self.count(lambda: day_detail(emp, self.oct14))
        for hh in (11, 12, 13):
            s = self.session(self.asha, self.oct14, hh, status="active")
            DutyTrack.objects.create(
                session=s,
                employee=self.asha,
                branch=self.north,
                started_at=ist(self.oct14, hh),
                state_since=ist(self.oct14, hh),
                status=DutyTrack.STATUS_ENDED,
                ended_at=ist(self.oct14, hh, 30),
            )
            made_on(
                OutpassRequest.objects.create(employee=self.asha, destination="Bank", reason="x"), ist(self.oct14, hh)
            )
            EmployeePermission.objects.create(employee=self.asha, date=self.oct14, permission_time=time(hh, 0))
            MissingPunchRequest.objects.create(
                employee=self.asha, date=self.oct14, punch_time=time(hh, 0), punch_type="IN", reason="x"
            )
        approval.clear_cache()
        self.assertEqual(self.count(lambda: day_detail(emp, self.oct14)), before)

    def test_compensation_rows_add_a_fixed_batch(self):
        approval.clear_cache()
        emp = Employee.objects.defer("photo_url").get(pk=self.asha.pk)
        d = date(2026, 10, 18)
        before = self.count(lambda: day_detail(emp, d))
        for _n in range(3):
            HolidayWorkClaim.objects.create(employee=self.asha, work_date=d, shifts=Decimal("1.00"), status="rejected")
        approval.clear_cache()
        self.assertEqual(self.count(lambda: day_detail(emp, d)), before)
