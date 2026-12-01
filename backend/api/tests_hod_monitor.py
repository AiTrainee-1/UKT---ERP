"""HOD Employee Monitor (owner brief 2026-11-30): a Department Head's read-only view of their reports, for the apps.

Pinned here:
  * access - only an ACTIVE Department Head's employee token (anyone else, a deactivated head and an HR token: 403
    code not_hod); only the people who really report to them under the one-HOD-per-employee rule (another head's
    employee, a carved-out or re-assigned employee, the head's own record and an unknown id: the same 404 code
    not_found); NOT gated by the head's can_approve_* switches; every view audit-logged, a refusal never;
  * the shape of every endpoint (the contract the mobile app and the Employee Web App code against);
  * the calendar days are exactly the employee's own GET /api/attendance/employee/<pk> rows (plus the markers);
  * the month filters of On-Duty and requests, the request statuses / categories / trail / remarks;
  * the journey route opens for the head whatever the On-Duty switch, while GET /api/tracking/journeys/<id> keeps its
    own rule (tests_hod_journey_access);
  * GET /api/manager/me says canMonitor.

Run: DATABASE_URL= DB_NAME=uktex_hodmon python manage.py test api.tests_hod_monitor
"""

from datetime import date, datetime, time
from decimal import Decimal

from django.test import TestCase

from . import approval_workflow as approval
from .clock import FACTORY_TZ, ist_today
from .hr_edit_marks import REVERTED_COMMENT
from .models import (
    AttendanceLog,
    AttendanceOverrideRequest,
    AuditLog,
    Branch,
    CasualLeaveRequest,
    Department,
    DepartmentManager,
    Designation,
    DutyTrack,
    DutyTrackSegment,
    Employee,
    EmployeePermission,
    EmployeeShiftAssignment,
    HolidayWorkClaim,
    HRUser,
    LeaveRequest,
    ManagerDepartmentAssignment,
    ManagerEmployeeAssignment,
    ManagerEmployeeExclusion,
    MissingPunchRequest,
    OnDutyPunchVerification,
    OnDutySession,
    ShiftTemplate,
)
from .tests_geo_tracking_support import employee_headers, hr_headers

MONTH = "2026-10"
OCT = date(2026, 10, 1)
SWITCHES = (
    "can_approve_leaves",
    "can_approve_permissions",
    "can_approve_resignations",
    "can_approve_attendance",
    "can_approve_casual_leave",
    "can_approve_on_duty",
    "can_approve_missing_punch",
    "can_approve_compensation",
)
EMPLOYEE_KEYS = {
    "id",
    "code",
    "name",
    "designation",
    "department",
    "branch",
    "employmentType",
    "photoUrl",
    "today",
    "pendingRequests",
}
REQUEST_KEYS = {
    "key",
    "category",
    "categoryLabel",
    "title",
    "dates",
    "date",
    "submittedAt",
    "status",
    "statusLabel",
    "stage",
    "reason",
    "remarks",
    "trail",
}
FLAGS = ("hasOnDuty", "hasLeave", "hasCl", "hasPermission", "hasCompensation")


def ist(d: date, hh: int, mm: int = 0) -> datetime:
    return datetime.combine(d, time(hh, mm), tzinfo=FACTORY_TZ)


class _World(TestCase):
    """Branch North: Sewing (head Suresh; Asha, Bala, Chitra) and Cutting (head Kavya; Dev). Asha has a month of
    attendance, requests and an On-Duty day with a recorded route in October 2026."""

    def setUp(self):
        super().setUp()
        approval.clear_cache()
        self.addCleanup(approval.clear_cache)
        self.north = Branch.objects.create(name="North", code="HM-N")
        self.sewing = Department.objects.create(name="Sewing", branch=self.north)
        self.cutting = Department.objects.create(name="Cutting", branch=self.north)
        self.tailor = Designation.objects.create(title="Tailor")

        self.suresh = self.emp("HM1", "Suresh", self.sewing)
        self.m = self.head(self.suresh, self.sewing)
        self.asha = self.emp("HM2", "Asha", self.sewing)
        self.bala = self.emp("HM3", "Bala", self.sewing)
        self.chitra = self.emp("HM4", "Chitra", self.sewing)
        self.kavya = self.emp("HM5", "Kavya", self.cutting)
        self.m_cutting = self.head(self.kavya, self.cutting)
        self.dev = self.emp("HM6", "Dev", self.cutting)
        self.gone = self.emp("HM7", "Gone", self.sewing, status="inactive")
        self.hr = HRUser.objects.create(username="hm_admin", password_hash="x", is_super_admin=True)

        shift = ShiftTemplate.objects.create(name="General", start_time=time(9, 0), end_time=time(18, 0))
        EmployeeShiftAssignment.objects.create(employee=self.asha, shift=shift, effective_from=date(2026, 1, 1))
        # Tue 13 Oct: an ordinary day at work
        for t, kind in ((time(9, 2), "IN"), (time(18, 5), "OUT")):
            AttendanceLog.objects.create(
                employee=self.asha, date=date(2026, 10, 13), punch_time=t, punch_type=kind, source="biometric:t1"
            )
        # Wed 14 Oct: an On-Duty day with its route and one stop
        self.session = self.on_duty(self.asha, date(2026, 10, 14))
        self.punch = OnDutyPunchVerification.objects.create(
            session=self.session,
            employee=self.asha,
            punch_date=date(2026, 10, 14),
            punch_time=time(10, 30, 15),
            punch_type="IN",
            punch_number=1,
            latitude=Decimal("11.108500"),
            longitude=Decimal("77.341100"),
            photo="on_duty_punch_verifications/x.jpg",
            status="pending",
        )
        self.track = DutyTrack.objects.create(
            session=self.session,
            employee=self.asha,
            branch=self.north,
            started_at=ist(date(2026, 10, 14), 10, 5),
            status=DutyTrack.STATUS_ENDED,
            ended_at=ist(date(2026, 10, 14), 16, 0),
            end_reason=DutyTrack.END_MANUAL,
            state=DutyTrack.STATE_ENDED,
            state_since=ist(date(2026, 10, 14), 10, 5),
            distance_m=12340,
        )
        DutyTrackSegment.objects.create(
            track=self.track,
            seq_no=1,
            kind="stop",
            started_at=ist(date(2026, 10, 14), 10, 20),
            ended_at=ist(date(2026, 10, 14), 11, 5),
            duration_s=2700,
            center_lat=Decimal("11.108400"),
            center_lng=Decimal("77.341000"),
            address="Client Mill, Tiruppur",
        )
        # Thu 15 - Fri 16 Oct: leave the head and HR approved
        self.leave = LeaveRequest.objects.create(
            employee=self.asha,
            type="sick",
            start_date="2026-10-15",
            end_date="2026-10-16",
            total_days=2,
            reason="Fever",
            status="approved",
            approval_trail=[
                {"role": "hod", "decision": "approved", "by": "Suresh Test", "at": "2026-10-10T09:00:00+05:30"},
                {
                    "role": "hr",
                    "decision": "approved",
                    "by": "Meena",
                    "at": "2026-10-11T09:00:00+05:30",
                    "comment": "ok",
                },
            ],
        )
        # Mon 12 Oct: a Morning Late-In permission still waiting for the head
        self.permission = EmployeePermission.objects.create(
            employee=self.asha,
            date=date(2026, 10, 12),
            permission_time=time(9, 0),
            type=EmployeePermission.TYPE_MORNING_LATE_IN,
            reason="Bank",
            approval_trail=[],
        )
        # Tue 20 Oct: an approved Casual Leave; Wed 21: a missing punch waiting for the head
        self.cl = CasualLeaveRequest.objects.create(
            employee=self.asha, date=date(2026, 10, 20), reason="Family", status="approved", approval_trail=[]
        )
        self.missing = MissingPunchRequest.objects.create(
            employee=self.asha,
            date=date(2026, 10, 21),
            punch_time=time(18, 0),
            punch_type="OUT",
            reason="Forgot",
            approval_trail=[],
        )
        # Sun 18 Oct worked: a compensation claim; Thu 22: an attendance edit the head rejected; Fri 23: one HR took back
        self.claim = HolidayWorkClaim.objects.create(
            employee=self.asha, work_date=date(2026, 10, 18), shifts=Decimal("1.00"), approval_trail=[]
        )
        self.edit = AttendanceOverrideRequest.objects.create(
            employee=self.asha,
            date=date(2026, 10, 22),
            previous_values={"status": "absent", "shiftsEarned": 0},
            requested_values={"status": "present", "shiftsEarned": 1},
            requested_by="Meena",
            reason="Punch missed",
            status="rejected",
            approval_trail=[{"role": "hod", "decision": "rejected", "by": "Suresh Test", "comment": "She was absent"}],
        )
        self.withdrawn = AttendanceOverrideRequest.objects.create(
            employee=self.asha,
            date=date(2026, 10, 23),
            previous_values={},
            requested_values={"status": "present"},
            requested_by="Meena",
            reason="x",
            status="rejected",
            review_comment=REVERTED_COMMENT,
            approval_trail=[],
        )
        # September: one rejected leave (another month)
        self.sep_leave = LeaveRequest.objects.create(
            employee=self.asha,
            start_date="2026-09-21",
            end_date="2026-09-21",
            reason="Trip",
            status="rejected",
            approval_trail=[{"role": "hod", "decision": "rejected", "by": "Suresh Test", "comment": "Busy week"}],
        )
        # Dev (Cutting) has an On-Duty route too
        self.dev_track = DutyTrack.objects.create(
            session=self.on_duty(self.dev, date(2026, 10, 14)),
            employee=self.dev,
            branch=self.north,
            started_at=ist(date(2026, 10, 14), 10, 0),
            state_since=ist(date(2026, 10, 14), 10, 0),
        )

    # ── builders ──────────────────────────────────────────────────────────────

    def emp(self, code, first, dept, status="active"):
        return Employee.objects.create(
            employee_code=code,
            first_name=first,
            last_name="Test",
            status=status,
            employment_type="staff",
            department=dept,
            designation=self.tailor,
            branch=self.north,
        )

    @staticmethod
    def head(emp, dept):
        m = DepartmentManager.objects.create(employee=emp)
        ManagerDepartmentAssignment.objects.create(manager=m, department=dept)
        return m

    @staticmethod
    def on_duty(emp, d):
        s = OnDutySession.objects.create(
            employee=emp, destination="Client Mill", branch=emp.branch, status="completed", approval_trail=[]
        )
        OnDutySession.objects.filter(pk=s.pk).update(
            created_at=ist(d, 10, 0), started_at=ist(d, 10, 0), employee_ended_at=ist(d, 16, 0)
        )
        s.refresh_from_db()
        return s

    # ── calls ─────────────────────────────────────────────────────────────────

    def get(self, viewer, url, **params):
        headers = hr_headers(viewer) if isinstance(viewer, HRUser) else employee_headers(viewer)
        return self.client.get(f"/api/manager/monitor/{url}", params, **headers)

    def ok(self, viewer, url, **params):
        r = self.get(viewer, url, **params)
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()

    def employee_routes(self, emp):
        return [
            f"employees/{emp.id}/attendance",
            f"employees/{emp.id}/day",
            f"employees/{emp.id}/on-duty",
            f"employees/{emp.id}/requests",
            f"employees/{emp.id}/requests/leave-{self.leave.id}",
        ]


class AccessTests(_World):
    def assert_not_hod(self, viewer):
        for url in ["employees", *self.employee_routes(self.asha), f"journeys/{self.track.pk}"]:
            r = self.get(viewer, url)
            self.assertEqual(r.status_code, 403, url)
            self.assertEqual(r.json()["code"], "not_hod", url)

    def assert_hidden(self, viewer, emp, track=None):
        for url in self.employee_routes(emp):
            r = self.get(viewer, url)
            self.assertEqual(r.status_code, 404, url)
            self.assertEqual(r.json(), {"error": "Employee not found", "code": "not_found"}, url)
        if track is not None:
            r = self.get(viewer, f"journeys/{track.pk}")
            self.assertEqual((r.status_code, r.json()["code"]), (404, "not_found"))

    def test_an_ordinary_employee_is_refused(self):
        self.assert_not_hod(self.bala)
        self.assertFalse(AuditLog.objects.filter(module="hod_monitor").exists())

    def test_an_hr_token_is_refused(self):
        self.assert_not_hod(self.hr)

    def test_a_deactivated_head_is_refused(self):
        self.m.is_active = False
        self.m.save()
        self.assert_not_hod(self.suresh)

    def test_another_heads_employee_is_not_found(self):
        self.assert_hidden(self.suresh, self.dev, self.dev_track)
        self.assert_hidden(self.kavya, self.asha, self.track)
        self.assertEqual(
            self.ok(self.kavya, f"employees/{self.dev.id}/attendance", month=MONTH)["employee"]["id"], self.dev.id
        )

    def test_the_heads_own_record_is_not_found(self):
        self.assert_hidden(self.suresh, self.suresh)
        self.assertNotIn(self.suresh.id, {e["id"] for e in self.ok(self.suresh, "employees")["employees"]})

    def test_a_carved_out_employee_is_not_found(self):
        ManagerEmployeeExclusion.objects.create(manager=self.m, employee=self.asha)
        self.assert_hidden(self.suresh, self.asha, self.track)
        self.assertNotIn(self.asha.id, {e["id"] for e in self.ok(self.suresh, "employees")["employees"]})

    def test_an_employee_assigned_to_another_head_moves_with_them(self):
        ManagerEmployeeAssignment.objects.create(manager=self.m_cutting, employee=self.asha)
        self.assert_hidden(self.suresh, self.asha, self.track)
        self.assertEqual(self.get(self.kavya, f"employees/{self.asha.id}/on-duty").status_code, 200)
        self.assertEqual(self.get(self.kavya, f"journeys/{self.track.pk}").status_code, 200)

    def test_an_unknown_id_reads_the_same(self):
        r = self.get(self.suresh, "employees/999999/attendance")
        self.assertEqual((r.status_code, r.json()), (404, {"error": "Employee not found", "code": "not_found"}))

    def test_the_approval_switches_do_not_limit_monitoring(self):
        for flag in SWITCHES:
            setattr(self.m, flag, False)
        self.m.save()
        for url in self.employee_routes(self.asha):
            self.assertEqual(self.get(self.suresh, url, month=MONTH).status_code, 200, url)
        self.assertEqual(self.get(self.suresh, f"journeys/{self.track.pk}").status_code, 200)
        # GET /api/tracking/journeys/<id> keeps its own rule (tests_hod_journey_access): closed with the switch off
        r = self.client.get(f"/api/tracking/journeys/{self.track.pk}", **employee_headers(self.suresh))
        self.assertEqual(r.status_code, 404)

    def test_an_inactive_report_is_not_listed_but_still_opens(self):
        listed = {e["id"] for e in self.ok(self.suresh, "employees")["employees"]}
        self.assertEqual(listed, {self.asha.id, self.bala.id, self.chitra.id})
        self.assertEqual(self.get(self.suresh, f"employees/{self.gone.id}/attendance").status_code, 200)


class AuditTests(_World):
    def test_every_view_is_logged(self):
        for url in self.employee_routes(self.asha):
            self.ok(self.suresh, url, month=MONTH)
        self.ok(self.suresh, "employees")
        self.ok(self.suresh, f"journeys/{self.track.pk}")
        logs = list(AuditLog.objects.filter(module="hod_monitor").order_by("id"))
        self.assertEqual(len(logs), 7)
        for log in logs:
            self.assertEqual((log.action, log.user_type, log.user_id), ("view", "employee", self.suresh.id))
            self.assertTrue(log.record_description.startswith("Department Head viewed "), log.record_description)
        self.assertEqual([log.record_id for log in logs[:5]], [self.asha.id] * 5)
        self.assertIn("the attendance of Asha Test (HM2) for October 2026", logs[0].record_description)
        self.assertIn(f"the request leave-{self.leave.id}", logs[4].record_description)
        self.assertIsNone(logs[5].record_id)
        self.assertEqual(logs[6].record_id, self.track.pk)
        self.assertIn("the journey of Asha Test (HM2)", logs[6].record_description)

    def test_a_refusal_is_not_logged(self):
        self.get(self.suresh, f"employees/{self.dev.id}/attendance")
        self.get(self.bala, "employees")
        self.get(self.suresh, f"journeys/{self.dev_track.pk}")
        self.assertFalse(AuditLog.objects.filter(module="hod_monitor").exists())


class ListTests(_World):
    def test_the_list(self):
        self.asha.photo_url = "data:image/png;base64,iVBORw0KGgo="
        self.asha.save()
        body = self.ok(self.suresh, "employees")
        self.assertEqual(body["manager"], {"id": self.m.id, "name": "Suresh Test", "employeeId": self.suresh.id})
        self.assertEqual((body["total"], body["headcount"]), (3, 3))
        rows = body["employees"]
        self.assertEqual([r["name"] for r in rows], ["Asha Test", "Bala Test", "Chitra Test"])
        asha = rows[0]
        self.assertEqual(set(asha), EMPLOYEE_KEYS)
        self.assertEqual(
            (asha["code"], asha["designation"], asha["department"], asha["branch"]),
            ("HM2", "Tailor", "Sewing", "North"),
        )
        self.assertIn(f"/api/employees/{self.asha.id}/photo?v=", asha["photoUrl"])
        self.assertIsNone(rows[1]["photoUrl"])
        self.assertEqual(set(asha["today"]), {"status", "label", "firstPunch", "lastPunch", "inProgress", "isLate"})
        # waiting: the permission and the missing punch (and the compensation claim); decided ones never count
        self.assertEqual(asha["pendingRequests"], 3)
        self.assertEqual(rows[1]["pendingRequests"], 0)

    def test_search(self):
        self.assertEqual([e["name"] for e in self.ok(self.suresh, "employees", q="bal")["employees"]], ["Bala Test"])
        self.assertEqual([e["code"] for e in self.ok(self.suresh, "employees", q="hm4")["employees"]], ["HM4"])
        body = self.ok(self.suresh, "employees", q="tailor sewing")
        self.assertEqual((body["total"], body["headcount"]), (3, 3))
        self.assertEqual(self.ok(self.suresh, "employees", q="dev")["total"], 0)  # Dev is Kavya's

    def test_today_chip(self):
        today = ist_today()
        CasualLeaveRequest.objects.create(employee=self.bala, date=today, reason="x", status="approved")
        rows = {e["id"]: e["today"] for e in self.ok(self.suresh, "employees")["employees"]}
        self.assertEqual((rows[self.bala.id]["status"], rows[self.bala.id]["label"]), ("casual_leave", "Casual Leave"))
        self.assertIn(rows[self.chitra.id]["status"], ("not_punched", "weekly_off", "holiday"))
        self.assertIsNone(rows[self.chitra.id]["firstPunch"])


class AttendanceTests(_World):
    def test_the_month(self):
        body = self.ok(self.suresh, f"employees/{self.asha.id}/attendance", month=MONTH)
        self.assertEqual(set(body), {"employee", "month", "summary", "days", "breakdown"})
        self.assertEqual(set(body["employee"]), EMPLOYEE_KEYS)
        self.assertEqual(
            body["month"], {"key": "2026-10", "label": "October 2026", "prev": "2026-09", "next": "2026-11"}
        )
        self.assertTrue(
            {"present", "halfDay", "absent", "onLeave", "holidays", "late", "earlyOut", "permissions", "shifts"}
            <= set(body["summary"])
        )
        self.assertEqual(len(body["days"]), 31)

    def test_the_days_are_the_employees_own_calendar(self):
        body = self.ok(self.suresh, f"employees/{self.asha.id}/attendance", month=MONTH)
        own = self.client.get(
            f"/api/attendance/employee/{self.asha.id}", {"month": 10, "year": 2026}, **employee_headers(self.asha)
        ).json()
        self.assertEqual([{k: v for k, v in d.items() if k not in FLAGS} for d in body["days"]], own["records"])
        self.assertEqual(body["summary"]["present"], own["summary"]["present"])
        # the Working Days Breakdown is the employee's own too (both from the same day records)
        self.assertIsInstance(own["breakdown"], dict)
        self.assertEqual(body["breakdown"], own["breakdown"])

    def test_the_markers(self):
        days = {d["date"]: d for d in self.ok(self.suresh, f"employees/{self.asha.id}/attendance", month=MONTH)["days"]}
        marked = {k: sorted(day for day, d in days.items() if d[k]) for k in FLAGS}
        self.assertEqual(marked["hasOnDuty"], ["2026-10-14"])
        self.assertEqual(marked["hasLeave"], ["2026-10-15", "2026-10-16"])
        self.assertEqual(marked["hasCl"], ["2026-10-20"])
        self.assertEqual(marked["hasPermission"], ["2026-10-12"])
        self.assertEqual(marked["hasCompensation"], ["2026-10-18"])

    def test_the_current_month_by_default_has_no_next(self):
        body = self.ok(self.suresh, f"employees/{self.asha.id}/attendance")
        self.assertEqual(body["month"]["key"], ist_today().strftime("%Y-%m"))
        self.assertIsNone(body["month"]["next"])

    def test_a_bad_month(self):
        for raw in ("2026-13", "October", "2026-1"):
            r = self.get(self.suresh, f"employees/{self.asha.id}/attendance", month=raw)
            self.assertEqual((r.status_code, r.json()["code"]), (400, "bad_month"), raw)


class DayTests(_World):
    KEYS = {
        "date",
        "dayKind",
        "status",
        "statusLabel",
        "shiftsEarned",
        "shift",
        "punches",
        "late",
        "earlyOut",
        "permissions",
        "compensation",
        "leave",
        "casualLeave",
        "onDuty",
        "notes",
    }

    def day(self, d):
        return self.ok(self.suresh, f"employees/{self.asha.id}/day", date=d)

    def test_an_ordinary_day(self):
        body = self.day("2026-10-13")
        self.assertTrue(self.KEYS <= set(body))
        self.assertEqual(body["shift"], {"name": "General", "start": "09:00", "end": "18:00", "graceMinutes": 15})
        self.assertEqual(
            [(p["time"], p["type"], p["source"], p["sourceLabel"], p["location"]) for p in body["punches"]],
            [
                ("09:02:00", "in", "biometric:t1", "Biometric", None),
                ("18:05:00", "out", "biometric:t1", "Biometric", None),
            ],
        )
        self.assertEqual(set(body["late"]), {"isLate", "minutes", "reason"})
        self.assertEqual(set(body["earlyOut"]) >= {"isEarly", "minutes", "reason", "penalty"}, True)
        self.assertEqual((body["leave"], body["casualLeave"], body["onDuty"], body["permissions"]), ([], [], [], []))
        # the day's row is exactly the calendar's
        days = self.ok(self.suresh, f"employees/{self.asha.id}/attendance", month=MONTH)["days"]
        self.assertEqual(body["calendarDay"], {k: v for k, v in days[12].items() if k not in FLAGS})
        self.assertEqual((body["status"], body["shiftsEarned"]), (days[12]["status"], days[12]["shiftsEarned"]))

    def test_an_on_duty_day(self):
        body = self.day("2026-10-14")
        punch = next(p for p in body["punches"] if p["kind"] == "on_duty")
        self.assertEqual((punch["time"], punch["type"], punch["counted"]), ("10:30:15", "in", False))
        self.assertEqual(
            punch["location"], {"lat": 11.1085, "lng": 77.3411, "address": "Client Mill, Tiruppur", "accuracyM": None}
        )
        [od] = body["onDuty"]
        self.assertTrue({"id", "status", "from", "to", "purpose", "place", "journeyId"} <= set(od))
        self.assertEqual((od["id"], od["place"], od["journeyId"]), (self.session.id, "Client Mill", self.track.pk))

    def test_leave_permission_cl(self):
        self.assertEqual(
            [(r["type"], r["status"], r["halfDay"], r["slot"], r["reason"]) for r in self.day("2026-10-15")["leave"]],
            [("sick", "approved", False, None, "Fever")],
        )
        [perm] = self.day("2026-10-12")["permissions"]
        self.assertEqual(
            {k: perm[k] for k in ("type", "typeLabel", "status", "from", "to", "reason")},
            {
                "type": "morning_late_in",
                "typeLabel": EmployeePermission.TYPE_LABELS["morning_late_in"],
                "status": "pending",
                "from": "09:00",
                "to": "10:00",
                "reason": "Bank",
            },
        )
        self.assertEqual(
            [(r["portion"], r["status"], r["reason"]) for r in self.day("2026-10-20")["casualLeave"]],
            [("full", "approved", "Family")],
        )

    def test_a_bad_date(self):
        r = self.get(self.suresh, f"employees/{self.asha.id}/day", date="2026-10-32")
        self.assertEqual((r.status_code, r.json()["code"]), (400, "bad_date"))


class OnDutyTests(_World):
    def test_the_month(self):
        body = self.ok(self.suresh, f"employees/{self.asha.id}/on-duty", month=MONTH)
        [item] = body["items"]
        self.assertTrue(
            {
                "id",
                "date",
                "status",
                "statusLabel",
                "requestedAt",
                "purpose",
                "place",
                "from",
                "to",
                "durationMinutes",
                "punches",
                "places",
                "journeyId",
                "distanceKm",
            }
            <= set(item)
        )
        self.assertEqual(
            (item["id"], item["date"], item["status"], item["statusLabel"], item["place"]),
            (self.session.id, "2026-10-14", "completed", "Completed", "Client Mill"),
        )
        self.assertEqual((item["from"], item["to"], item["durationMinutes"]), ("10:00", "16:00", 360))
        self.assertEqual((item["journeyId"], item["distanceKm"]), (self.track.pk, 12.34))
        [punch] = item["punches"]
        self.assertEqual(
            {k: punch[k] for k in ("time", "type", "location")},
            {
                "time": "10:30:15",
                "type": "in",
                "location": {"lat": 11.1085, "lng": 77.3411, "address": "Client Mill, Tiruppur"},
            },
        )
        self.assertEqual(
            {k: v for k, v in item["places"][0].items() if k in ("name", "lat", "lng", "arrivedAt", "leftAt")},
            {"name": "Client Mill, Tiruppur", "lat": 11.1084, "lng": 77.341, "arrivedAt": "10:20", "leftAt": "11:05"},
        )

    def test_another_month_is_empty(self):
        self.assertEqual(self.ok(self.suresh, f"employees/{self.asha.id}/on-duty", month="2026-09")["items"], [])

    def test_the_journey_is_the_route_the_apps_read(self):
        body = self.ok(self.suresh, f"journeys/{self.track.pk}")
        own = self.client.get(f"/api/tracking/journeys/{self.track.pk}", **employee_headers(self.asha)).json()
        self.assertEqual(set(body), set(own))
        for part in ("segments", "events", "path", "punches", "timeline"):
            self.assertEqual(body[part], own[part], part)
        self.assertEqual(body["track"]["id"], self.track.pk)

    def test_an_unknown_journey(self):
        r = self.get(self.suresh, "journeys/999999")
        self.assertEqual((r.status_code, r.json()), (404, {"error": "Journey not found", "code": "not_found"}))


class RequestTests(_World):
    def requests(self, **params):
        return self.ok(self.suresh, f"employees/{self.asha.id}/requests", **{"month": MONTH, **params})

    def test_the_month(self):
        body = self.requests()
        self.assertEqual(body["counts"], {"pending": 3, "approved": 3, "rejected": 1})
        self.assertEqual(
            [(c["key"], c["count"]) for c in body["categories"]],
            [
                ("leave", 1),
                ("permission", 1),
                ("compensation", 1),
                ("casual_leave", 1),
                ("on_duty", 1),
                ("missing_punch", 1),
                ("attendance_edit", 1),
            ],
        )
        for item in body["items"]:
            self.assertTrue(REQUEST_KEYS <= set(item), item["key"])
        keys = [i["key"] for i in body["items"]]
        self.assertNotIn(f"attendance_correction-{self.withdrawn.id}", keys)  # taken back by HR: never decided
        self.assertEqual(keys[0], f"attendance_correction-{self.edit.id}")  # newest day first

    def test_status_and_category_filters(self):
        body = self.requests(status="pending")
        self.assertEqual(sorted(i["category"] for i in body["items"]), ["compensation", "missing_punch", "permission"])
        self.assertEqual({i["status"] for i in body["items"]}, {"pending"})
        self.assertEqual(
            body["counts"], {"pending": 3, "approved": 3, "rejected": 1}
        )  # counts follow the category only
        self.assertEqual(sum(c["count"] for c in body["categories"]), 3)  # categories follow the status
        body = self.requests(category="leave")
        self.assertEqual([i["key"] for i in body["items"]], [f"leave-{self.leave.id}"])
        self.assertEqual(body["counts"], {"pending": 0, "approved": 1, "rejected": 0})
        self.assertEqual(self.requests(status="rejected", category="leave")["items"], [])
        self.assertEqual([i["key"] for i in self.requests(month="2026-09")["items"]], [f"leave-{self.sep_leave.id}"])

    def test_a_request_and_its_trail(self):
        leave = next(i for i in self.requests()["items"] if i["category"] == "leave")
        self.assertEqual(
            {k: leave[k] for k in ("category", "categoryLabel", "date", "status", "statusLabel", "stage", "reason")},
            {
                "category": "leave",
                "categoryLabel": "Leave",
                "date": "2026-10-15",
                "status": "approved",
                "statusLabel": "Approved",
                "stage": None,
                "reason": "Fever",
            },
        )
        self.assertTrue(leave["dates"].startswith("15 Oct - 16 Oct 2026"), leave["dates"])
        self.assertEqual(
            [(e["role"], e["roleLabel"], e["name"], e["action"], e["comment"]) for e in leave["trail"]],
            [
                ("employee", "Employee", "Asha Test", "submitted", None),
                ("hod", "Department Head", "Suresh Test", "approved", None),
                ("hr", "HR", "Meena", "approved", "ok"),
            ],
        )
        self.assertEqual(leave["remarks"], "ok")
        waiting = next(i for i in self.requests()["items"] if i["category"] == "missing_punch")
        self.assertEqual((waiting["status"], waiting["stage"]), ("pending", "Department Head"))
        edit = next(i for i in self.requests()["items"] if i["category"] == "attendance_edit")
        self.assertEqual(
            [(e["role"], e["name"], e["action"]) for e in edit["trail"]],
            [("hr", "Meena", "submitted"), ("hod", "Suresh Test", "rejected")],
        )
        self.assertEqual((edit["status"], edit["remarks"]), ("rejected", "She was absent"))

    def test_one_request(self):
        url = f"employees/{self.asha.id}/requests"
        body = self.ok(self.suresh, f"{url}/on_duty-{self.session.id}")
        self.assertTrue(REQUEST_KEYS <= set(body))
        self.assertEqual(body["onDuty"]["journeyId"], self.track.pk)
        self.assertNotIn("canAct", body["approval"])
        self.assertTrue(body["approval"]["steps"])
        self.assertEqual(
            self.ok(self.suresh, f"{url}/attendance_edit-{self.edit.id}")["key"],
            f"attendance_correction-{self.edit.id}",
        )
        self.assertEqual(self.ok(self.suresh, f"{url}/compensation-{self.claim.id}")["category"], "compensation")
        for key in (
            f"attendance_correction-{self.withdrawn.id}",
            "leave-999999",
            "nonsense",
            f"leave-{self.leave.id}x",
        ):
            r = self.get(self.suresh, f"{url}/{key}")
            self.assertEqual((r.status_code, r.json()["code"]), (404, "not_found"), key)
        # Bala's page never opens Asha's request
        r = self.get(self.suresh, f"employees/{self.bala.id}/requests/leave-{self.leave.id}")
        self.assertEqual(r.status_code, 404)

    def test_bad_filters(self):
        r = self.get(self.suresh, f"employees/{self.asha.id}/requests", status="maybe")
        self.assertEqual((r.status_code, r.json()["code"]), (400, "bad_status"))
        r = self.get(self.suresh, f"employees/{self.asha.id}/requests", category="resignation")
        self.assertEqual((r.status_code, r.json()["code"]), (400, "bad_category"))


class ManagerMeTests(_World):
    def me(self, viewer):
        return self.client.get("/api/manager/me", **employee_headers(viewer)).json()

    def test_can_monitor(self):
        self.assertIs(self.me(self.suresh)["canMonitor"], True)
        for flag in SWITCHES:
            setattr(self.m, flag, False)
        self.m.save()
        self.assertIs(self.me(self.suresh)["canMonitor"], True)
        self.assertIs(self.me(self.bala)["canMonitor"], False)
        self.m.is_active = False
        self.m.save()
        self.assertIs(self.me(self.suresh)["canMonitor"], False)
