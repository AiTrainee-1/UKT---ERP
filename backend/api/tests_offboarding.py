"""Staff Resignation & Offboarding (Phase 3, 2026-11-28; api/offboarding/, migration 0199): the existing resignation flows
stay compatible (the apps' endpoints, the HOD screens, the Requests hub), the final approval no longer deactivates, the
management stage, notice / last working day maths, re-planning on a change, withdrawal, clearance, exit interview
confidentiality, the full & final settlement (prepare with the Missed Payroll engine mocked, the chain, salary visibility),
Confirm Employee Separation (validation, idempotent deactivation, shift end, the HOD block), permissions and branch scope.

smtplib is patched for every test (no test talks to a mail server); the portals are tests_offboarding_portal.py.
"""

from datetime import date, time, timedelta
from decimal import Decimal
from unittest import mock

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.utils import timezone

from . import approval_workflow as approval
from .clock import ist_today
from .hr_automation import letters, queue
from .jwt_utils import sign_token
from .models import (
    ActivityEntry,
    Advance,
    AutomationJob,
    Branch,
    Department,
    DepartmentManager,
    Designation,
    EmailMessageLog,
    Employee,
    EmployeeLoginSession,
    EmployeeShiftAssignment,
    ExitClearanceTask,
    ExitHandover,
    ExitInterview,
    FinalSettlement,
    Holiday,
    HrAutomationSettings,
    HRUser,
    IssuedLetter,
    ManagerDepartmentAssignment,
    OffboardingSettings,
    OffboardingTask,
    PayrollSettings,
    PortalLink,
    ResignationRequest,
    Role,
    ShiftTemplate,
)
from .offboarding import automation, records

SMTP = "api.email_service.smtplib.SMTP"
BASE = "/api/offboarding"
PDF = b"%PDF-1.4 a tiny resignation letter\n%%EOF"
PREVIEW = "api.offboarding.settlement._staff_preview"


def bearer(claims: dict) -> dict:
    return {"HTTP_AUTHORIZATION": f"Bearer {sign_token(claims)}"}


def hr_bearer(user: HRUser) -> dict:
    return bearer({"role": "hr", "hrUserId": user.id, "name": user.username})


def figures(gross="20000.00", pf="1800.00"):
    return {
        "gross": gross,
        "deductions": pf,
        "net": "18200.00",
        "slip": {"pf_deduction": pf, "esi_deduction": "0", "tds_deduction": "0", "other_deductions": "0"},
    }


@override_settings(EMAIL_ALLOW_SENDING=True)
class OffboardingBase(TestCase):
    def setUp(self):
        self.smtp = mock.patch(SMTP).start()
        mock.patch("api.email_service.smtplib.SMTP_SSL").start()
        self.addCleanup(mock.patch.stopall)
        approval.clear_cache()
        self.addCleanup(approval.clear_cache)
        automation.register()  # tests_hr_automation clears the queue handlers between its tests
        ps = PayrollSettings.get()
        for field, value in dict(
            smtp_host="smtp.gmail.com",
            smtp_port=587,
            smtp_username="hr@example.test",
            smtp_password="app-password-1234",
            smtp_from_email="hr@example.test",
            company_name="Acme Mills",
        ).items():
            setattr(ps, field, value)
        ps.save()
        HrAutomationSettings.objects.update_or_create(pk=1, defaults={"hr_notify_emails": "hrteam@example.test"})
        self.admin = HRUser.objects.create(username="off_admin", password_hash="x", is_super_admin=True)
        self.hr = hr_bearer(self.admin)
        self.branch = Branch.objects.create(name="Off Head Office", code="OFFHO", is_head_office=True)
        self.other_branch = Branch.objects.create(name="Off Unit 2", code="OFFU2")
        self.dept = Department.objects.create(name="IT", branch=self.branch)
        self.desig = Designation.objects.create(title="Application Developer", department=self.dept)
        self.emp = Employee.objects.create(
            employee_code="30085",
            first_name="Arun",
            last_name="Kumar",
            status="active",
            employment_type="staff",
            branch=self.branch,
            department=self.dept,
            designation=self.desig,
            email="arun@example.test",
            join_date="2018-01-15",
            salary_type="monthly",
            salary_amount=Decimal("30000"),
            salary_basic=Decimal("10000"),
            salary_da=Decimal("5000"),
            bank_account="123456789012",
            bank_ifsc="SBIN0001234",
            bank_name="SBI",
        )
        self.boss = Employee.objects.create(
            employee_code="HOD1",
            first_name="Suresh",
            last_name="Raj",
            status="active",
            employment_type="staff",
            branch=self.branch,
            email="suresh@example.test",
        )
        self.dm = DepartmentManager.objects.create(employee=self.boss)
        ManagerDepartmentAssignment.objects.create(manager=self.dm, department=self.dept)
        self.shift = ShiftTemplate.objects.create(
            name="General", branch=self.branch, shift_type="staff", start_time=time(9), end_time=time(18)
        )
        EmployeeShiftAssignment.objects.create(employee=self.emp, shift=self.shift, effective_from=date(2018, 1, 15))
        s = OffboardingSettings.get()
        departments = list(s.clearance_departments)
        for row in departments:
            if row["key"] != "hod":
                row["email"] = f"{row['key']}@example.test"
        s.clearance_departments = departments
        s.save()
        letters.ensure_defaults()
        self.emp_auth = bearer({"role": "employee", "employeeId": self.emp.id})
        self.hod_auth = bearer({"role": "employee", "employeeId": self.boss.id})

    def tearDown(self):
        # every automatic step ran: a hook that failed is only logged (offboarding.services.safe), so look for its trace
        failed = list(
            ActivityEntry.objects.filter(event__in=("automation_failed", "letters_failed")).values_list(
                "event", "detail"
            )
        )
        self.assertEqual(failed, [])
        super().tearDown()

    # ── helpers ──

    def login(self, permissions, branch=None, approvals=None):
        role = Role.objects.create(
            name=f"OFF role {Role.objects.count()}", permissions=permissions, approvals=approvals
        )
        user = HRUser.objects.create(
            username=f"off_{HRUser.objects.count()}", password_hash="x", role=role, category="admin", branch=branch
        )
        return hr_bearer(user)

    def post(self, path, body=None, headers=None):
        return self.client.post(f"{BASE}/{path}", body or {}, content_type="application/json", **(headers or self.hr))

    def put(self, path, body, headers=None):
        return self.client.put(f"{BASE}/{path}", body, content_type="application/json", **(headers or self.hr))

    def get(self, path, headers=None, **params):
        return self.client.get(f"{BASE}/{path}", params, **(headers or self.hr))

    def submit(self, **body):
        r = self.client.post(
            "/api/my/resignation", {"reason": "Career growth", **body}, content_type="application/json", **self.emp_auth
        )
        self.assertEqual(r.status_code, 201, r.content)
        return r.json()

    def hod_approve(self, pk):
        r = self.client.patch(
            f"/api/manager/resignations/{pk}/action",
            {"action": "approve", "comment": "ok"},
            content_type="application/json",
            **self.hod_auth,
        )
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()

    def hr_decide(self, pk, decision="approve", **extra):
        return self.post(f"requests/{pk}/decision", {"decision": decision, **extra})

    def accepted(self, **body) -> ResignationRequest:
        data = self.submit(**body)
        self.hod_approve(data["id"])
        r = self.hr_decide(data["id"])
        self.assertEqual(r.status_code, 200, r.content)
        return ResignationRequest.objects.get(pk=data["id"])

    def jobs(self, r, **filters):
        return AutomationJob.objects.filter(module="offboarding", ref_id=r.pk, **filters)

    def lwd_passed(self, r, days=1):
        """Move the resignation back in time so its last working day is behind us."""
        past = ist_today() - timedelta(days=days)
        ResignationRequest.objects.filter(pk=r.pk).update(
            submitted_on=past - timedelta(days=30), confirmed_lwd=past, last_working_date=past
        )
        r.refresh_from_db()
        records.refresh_stage(r)
        r.refresh_from_db()
        return past

    def ready(self, r):
        """Everything Confirm Employee Separation checks, except what a test wants to leave out."""
        ExitHandover.objects.create(
            resignation=r, summary="Files handed over", submitted_at=timezone.now(), submitted_by="Arun"
        )
        r.clearance_tasks.update(status="cleared", decided_at=timezone.now())
        with mock.patch(PREVIEW, return_value=figures()):
            self.assertEqual(self.post(f"requests/{r.pk}/settlement/prepare").status_code, 200)
        ResignationRequest.objects.filter(pk=r.pk).update(
            personal_email="arun.personal@example.test", personal_email_verified_at=timezone.now()
        )


# ═════════════════════════════ the existing flows stay compatible ═════════════════════════════


class Compatibility(OffboardingBase):
    def test_the_app_submission_keeps_its_json_and_starts_the_offboarding(self):
        data = self.submit(lastWorkingDate=(ist_today() + timedelta(days=40)).isoformat())
        for key in ("id", "employeeId", "employeeName", "status", "lastWorkingDate", "approval", "deptHeadStatus"):
            self.assertIn(key, data)
        self.assertEqual(data["status"], "pending")
        self.assertRegex(data["refNo"], rf"^RES-{ist_today().year}-\d{{4}}$")
        self.assertEqual(data["offboardingStage"], "under_review")
        self.assertEqual(data["noticeDays"], 30)
        self.assertEqual(data["computedLastWorkingDate"], (ist_today() + timedelta(days=30)).isoformat())
        self.assertEqual(data["requestedLastWorkingDate"], (ist_today() + timedelta(days=40)).isoformat())
        mine = self.client.get("/api/my/resignation", **self.emp_auth).json()
        self.assertEqual((mine["id"], mine["status"], mine["refNo"]), (data["id"], "pending", data["refNo"]))
        r = ResignationRequest.objects.get(pk=data["id"])
        ack = self.jobs(r, email_type="offboarding_acknowledgement").get()
        self.assertEqual(ack.to_emails, "arun@example.test")
        self.assertTrue(ack.attachments.get("letterIds"))
        review = self.jobs(r, email_type="offboarding_review_request").get()
        self.assertEqual(review.to_emails, "suresh@example.test")  # the HOD's step first
        self.assertTrue(self.jobs(r, email_type="offboarding_approval_reminder").exists())
        self.assertTrue(IssuedLetter.objects.filter(ref_id=r.pk, template__key="resignation_acknowledgement").exists())
        # a second resignation while one is open is still refused as before
        again = self.client.post(
            "/api/my/resignation", {"reason": "x"}, content_type="application/json", **self.emp_auth
        )
        self.assertEqual(again.status_code, 400)

    def test_the_final_approval_accepts_and_no_longer_deactivates(self):
        data = self.submit()
        hod = self.hod_approve(data["id"])
        self.assertEqual(hod["status"], "dept_approved")
        r = ResignationRequest.objects.get(pk=data["id"])
        # the review request moved to HR's step
        self.assertTrue(self.jobs(r, email_type="offboarding_review_request", to_emails="hrteam@example.test").exists())
        # HR decides through the OLD endpoint (the Resignations page of today)
        final = self.client.patch(
            f"/api/recruitment/resignations/{data['id']}/action",
            {"action": "approve", "hrComment": "Noted"},
            content_type="application/json",
            **self.hr,
        )
        self.assertEqual(final.status_code, 200, final.content)
        self.assertEqual(final.json()["status"], "approved")
        self.emp.refresh_from_db()
        self.assertEqual(self.emp.status, "active")  # owner 2026-11-28: only Confirm Employee Separation deactivates
        r.refresh_from_db()
        self.assertEqual(r.offboarding_stage, "notice_period")
        self.assertIsNotNone(r.accepted_at)
        self.assertEqual(r.confirmed_lwd, r.computed_lwd)
        self.assertEqual(r.clearance_tasks.count(), 7)
        self.assertEqual(r.clearance_tasks.get(dept_key="hod").assignee_email, "suresh@example.test")
        accepted = self.jobs(r, email_type="offboarding_accepted").get()
        letter = IssuedLetter.objects.get(pk=accepted.attachments["letterIds"][0])
        self.assertEqual(letter.template.key, "resignation_acceptance")
        self.assertTrue(PortalLink.objects.filter(purpose="offboarding", ref_id=r.pk, revoked_at__isnull=True).exists())
        self.assertTrue(automation.portal_url(r).startswith("http"))
        self.assertTrue(self.jobs(r, email_type="offboarding_clearance_request").exists())
        self.assertFalse(self.jobs(r, email_type="offboarding_approval_reminder", status="scheduled").exists())

    def test_the_hod_screens_and_the_requests_hub_see_the_same_request(self):
        data = self.submit()
        rows = self.client.get("/api/manager/resignations", **self.hod_auth).json()
        self.assertEqual([x["id"] for x in rows], [data["id"]])
        self.assertIn("refNo", rows[0])
        hub = self.client.get("/api/hr-requests", {"kind": "resignation"}, **self.hr)
        self.assertEqual(hub.status_code, 200, hub.content)
        self.assertIn(data["id"], [i.get("id") for i in hub.json().get("items", [])])

    @override_settings(FRONTEND_URL="")  # (set, FRONTEND_URL wins: settlement_automation.service.public_origin)
    def test_the_links_point_at_the_site_hr_decided_from(self):
        data = self.submit()
        self.hod_approve(data["id"])
        res = self.client.post(
            f"{BASE}/requests/{data['id']}/decision",
            {"decision": "approve"},
            content_type="application/json",
            HTTP_ORIGIN="https://hrms.example",
            **self.hr,
        )
        self.assertEqual(res.status_code, 200, res.content)
        r = ResignationRequest.objects.get(pk=data["id"])
        self.assertTrue(automation.portal_url(r).startswith("https://hrms.example/offboarding/"))
        # the queue (no request) issues the departments' links on the same site
        task = r.clearance_tasks.get(dept_key="it")
        self.assertTrue(automation.ensure_task_link(task).startswith("https://hrms.example/exit-clearance/"))

    def test_a_rejection_closes_the_plan(self):
        data = self.submit()
        r = ResignationRequest.objects.get(pk=data["id"])
        self.assertEqual(self.hr_decide(data["id"], "reject").json()["code"], "remark_required")
        res = self.hr_decide(data["id"], "reject", comment="Please talk to HR first")
        self.assertEqual(res.status_code, 200, res.content)
        r.refresh_from_db()
        self.assertEqual((r.status, r.offboarding_stage), ("rejected", "rejected"))
        self.assertFalse(self.jobs(r, status="scheduled").exists())

    def test_a_row_written_by_older_code_is_filled_when_opened(self):
        r = ResignationRequest.objects.create(employee=self.emp, reason="Old app", approval_trail=[])
        self.assertIsNone(r.ref_no)
        body = self.get(f"requests/{r.pk}").json()
        self.assertTrue(body["request"]["refNo"].startswith("RES-"))
        self.assertEqual(body["notice"]["days"], 30)
        self.assertEqual(body["request"]["stage"], "submitted")


# ═════════════════════════════ management's step ═════════════════════════════


class ManagementStep(OffboardingBase):
    def setUp(self):
        super().setUp()
        OffboardingSettings.objects.filter(pk=1).update(require_md_approval=True)

    def test_hr_final_approval_waits_for_the_md(self):
        from .tests_md_support import make_md, md_headers

        data = self.submit()
        self.hod_approve(data["id"])
        with mock.patch("api.whatsapp_approvals.notify_decision") as notify:
            self.assertEqual(self.hr_decide(data["id"]).status_code, 200)
            notify.assert_not_called()  # the employee hears when management decides
        r = ResignationRequest.objects.get(pk=data["id"])
        self.assertEqual((r.status, r.offboarding_stage, r.md_status), ("approved", "md_review", "pending"))
        self.assertIsNone(r.accepted_at)
        self.assertFalse(self.jobs(r, email_type="offboarding_accepted").exists())
        md = make_md()
        waiting = self.client.get("/api/md/offboarding/waiting", **md_headers(md)).json()
        self.assertEqual([i["id"] for i in waiting["items"]], [r.pk])
        self.assertTrue(waiting["requireMdApproval"])
        res = self.client.post(
            f"/api/md/offboarding/{r.pk}/decide",
            {"decision": "approve"},
            content_type="application/json",
            **md_headers(md),
        )
        self.assertEqual(res.status_code, 200, res.content)
        r.refresh_from_db()
        self.assertEqual((r.md_status, r.offboarding_stage), ("approved", "notice_period"))
        self.emp.refresh_from_db()
        self.assertEqual(self.emp.status, "active")
        # the HR endpoint is not the MD's (HR accounts only: require_md refuses others)
        self.assertEqual(self.client.get("/api/md/offboarding/waiting", **self.hr).status_code, 403)

    def test_hr_records_a_management_rejection_with_a_reason(self):
        data = self.submit()
        self.hod_approve(data["id"])
        self.hr_decide(data["id"])
        r = ResignationRequest.objects.get(pk=data["id"])
        self.assertEqual(
            self.post(f"requests/{r.pk}/md-decision", {"decision": "reject"}).json()["code"], "remark_required"
        )
        res = self.post(f"requests/{r.pk}/md-decision", {"decision": "reject", "comment": "Retain: counter offer"})
        self.assertEqual(res.status_code, 200, res.content)
        r.refresh_from_db()
        self.assertEqual((r.status, r.rejected_by, r.offboarding_stage), ("rejected", "md", "rejected"))


# ═════════════════════════════ notice period and the last working day ═════════════════════════════


class NoticeMaths(OffboardingBase):
    def test_calendar_and_working_days(self):
        saturday = date(2026, 11, 28)
        self.assertEqual(records.compute_lwd(saturday, 30, "calendar"), date(2026, 12, 28))  # the owner's example
        self.assertEqual(records.compute_lwd(saturday, 5, "working"), date(2026, 12, 4))  # Sunday 29 Nov skipped
        Holiday.objects.create(name="Local festival", date=date(2026, 12, 2))
        self.assertEqual(records.compute_lwd(saturday, 5, "working"), date(2026, 12, 5))
        self.assertEqual(records.working_days_between(date(2026, 11, 28), date(2026, 12, 5)), 5)

    def test_a_designation_has_its_own_notice(self):
        OffboardingSettings.objects.filter(pk=1).update(
            notice_by_designation=[{"designationId": self.desig.id, "days": 60}], notice_basis="calendar"
        )
        data = self.submit()
        self.assertEqual(data["noticeDays"], 60)
        self.assertEqual(data["computedLastWorkingDate"], (ist_today() + timedelta(days=60)).isoformat())

    def test_changing_the_last_working_day_plans_every_reminder_again(self):
        r = self.accepted()
        before = {j.email_type: j for j in self.jobs(r, stage="notice", status="scheduled")}
        self.assertIn("offboarding_handover_reminder", before)
        new_lwd = records.effective_lwd(r) + timedelta(days=10)
        res = self.post(f"requests/{r.pk}/lwd", {"date": new_lwd.isoformat(), "reason": "Project handover"})
        self.assertEqual(res.status_code, 200, res.content)
        for job in before.values():
            job.refresh_from_db()
            self.assertEqual(job.status, "cancelled")
        handover = self.jobs(r, stage="notice", status="scheduled", email_type="offboarding_handover_reminder").get()
        self.assertEqual(handover.due_at.date(), new_lwd - timedelta(days=15))
        changed = self.jobs(r, email_type="offboarding_lwd_changed").get()
        self.assertIn("suresh@example.test", changed.cc_emails)
        self.assertTrue(
            IssuedLetter.objects.get(pk=changed.attachments["letterIds"][0]).template.key == "lwd_confirmation"
        )
        r.refresh_from_db()
        self.assertEqual((r.confirmed_lwd, r.last_working_date), (new_lwd, new_lwd))
        self.assertEqual(r.lwd_history[-1]["reason"], "Project handover")

    def test_a_short_notice_skips_the_reminders_already_past(self):
        r = self.accepted(lastWorkingDate=(ist_today() + timedelta(days=2)).isoformat())
        self.assertEqual(records.effective_lwd(r), ist_today() + timedelta(days=2))
        planned = set(self.jobs(r, status="scheduled").values_list("email_type", flat=True))
        self.assertNotIn("offboarding_handover_reminder", planned)  # 15 days before: already past
        self.assertNotIn("offboarding_clearance_reminder", planned)  # 3 days before: past
        self.assertIn("offboarding_clearance_request", planned)  # a request still goes, now
        self.assertIn("offboarding_exit_interview", planned)
        self.assertIn("offboarding_final_day", planned)  # 1 day before: still ahead
        request = self.jobs(r, email_type="offboarding_clearance_request").first()
        self.assertLessEqual(request.due_at, timezone.now() + timedelta(seconds=5))
        notice = self.get(f"requests/{r.pk}").json()["notice"]
        self.assertTrue(notice["short"])
        self.assertEqual(notice["shortByDays"], 28)

    def test_early_release_and_waiver(self):
        r = self.accepted()
        current = records.effective_lwd(r)
        bad = self.post(
            f"requests/{r.pk}/early-release", {"date": (current + timedelta(days=1)).isoformat(), "reason": "x"}
        )
        self.assertEqual(bad.json()["code"], "date")
        res = self.post(
            f"requests/{r.pk}/early-release",
            {"date": (current - timedelta(days=10)).isoformat(), "reason": "Joining date of the new job"},
        )
        self.assertEqual(res.status_code, 200, res.content)
        body = res.json()
        self.assertTrue(body["notice"]["earlyRelease"])
        self.assertEqual(body["notice"]["effective"], (current - timedelta(days=10)).isoformat())
        res = self.post(f"requests/{r.pk}/notice-waiver", {"reason": "Management agreed"})
        self.assertTrue(res.json()["notice"]["noticeWaiver"])
        # an account whose role switched the resignation right off may do neither
        other = self.login({"recruitment": "edit"}, approvals={"resignation": False})
        self.assertEqual(self.post(f"requests/{r.pk}/notice-waiver", {"reason": "x"}, other).status_code, 403)


# ═════════════════════════════ withdrawal ═════════════════════════════


class Withdrawal(OffboardingBase):
    def test_an_approved_withdrawal_cancels_everything_and_the_employee_may_resign_again(self):
        r = self.accepted()
        self.assertTrue(self.jobs(r, status="scheduled").exists())
        res = self.post(f"requests/{r.pk}/withdrawal", {"action": "request", "reason": "Changed my mind"})
        self.assertEqual(res.json()["request"]["stage"], "withdrawal_requested")
        res = self.post(f"requests/{r.pk}/withdrawal", {"action": "approve", "reason": "Agreed with the HOD"})
        self.assertEqual(res.status_code, 200, res.content)
        r.refresh_from_db()
        self.assertEqual((r.offboarding_stage, r.status, r.rejected_by), ("withdrawn", "rejected", "withdrawn"))
        self.assertFalse(self.jobs(r, status="scheduled").exists())
        self.assertFalse(
            PortalLink.objects.filter(ref_id=r.pk, purpose="offboarding", revoked_at__isnull=True).exists()
        )
        self.assertFalse(r.clearance_tasks.filter(status="pending").exists())
        self.emp.refresh_from_db()
        self.assertEqual(self.emp.status, "active")
        self.submit()  # a new resignation is possible again

    def test_a_declined_withdrawal_goes_back_to_where_it_was(self):
        r = self.accepted()
        self.post(f"requests/{r.pk}/withdrawal", {"action": "request", "reason": "Maybe"})
        res = self.post(f"requests/{r.pk}/withdrawal", {"action": "reject", "reason": "Replacement already hired"})
        self.assertEqual(res.json()["request"]["stage"], "notice_period")


# ═════════════════════════════ clearance ═════════════════════════════


class Clearance(OffboardingBase):
    def test_a_decision_stops_the_departments_reminders_and_moves_the_stage(self):
        r = self.accepted()
        it = r.clearance_tasks.get(dept_key="it")
        mine = self.jobs(r, stage="clearance", status="scheduled", params__taskId=it.pk)
        self.assertTrue(mine.exists())
        self.assertEqual(
            self.post(f"requests/{r.pk}/clearance/{it.pk}", {"status": "issue_found"}).json()["code"], "remarks"
        )
        res = self.post(f"requests/{r.pk}/clearance/{it.pk}", {"status": "cleared", "remarks": "Laptop returned"})
        self.assertEqual(res.status_code, 200, res.content)
        self.assertFalse(mine.filter(status="scheduled").exists())
        r.refresh_from_db()
        self.assertEqual(r.offboarding_stage, "clearance")
        for task in r.clearance_tasks.filter(status="pending"):
            self.post(f"requests/{r.pk}/clearance/{task.pk}", {"status": "not_applicable", "remarks": "n/a"})
        r.refresh_from_db()
        self.assertEqual(r.offboarding_stage, "settlement")

    def test_add_a_department_and_resend_a_link(self):
        r = self.accepted()
        res = self.post(
            f"requests/{r.pk}/clearance", {"action": "add", "label": "Canteen", "email": "canteen@example.test"}
        )
        self.assertEqual(res.status_code, 200, res.content)
        canteen = r.clearance_tasks.get(label="Canteen")
        self.assertTrue(self.jobs(r, email_type="offboarding_clearance_request", params__taskId=canteen.pk).exists())
        res = self.post(f"requests/{r.pk}/clearance/{canteen.pk}/resend")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertTrue(automation.task_url(ExitClearanceTask.objects.get(pk=canteen.pk)).startswith("http"))


# ═════════════════════════════ the exit interview is confidential ═════════════════════════════


class InterviewConfidentiality(OffboardingBase):
    def test_answers_only_with_the_approval_right(self):
        r = self.accepted()
        ExitInterview.objects.create(
            resignation=r,
            ratings={"overall": 2},
            primary_reason="manager",
            suggestions="Better reviews",
            submitted_at=timezone.now(),
        )
        allowed = self.get(f"requests/{r.pk}/interview").json()
        self.assertEqual(allowed["answers"]["primaryReason"], "manager")
        no_right = self.login({"recruitment": "edit"}, approvals={"exit_feedback_view": False})
        hidden = self.get(f"requests/{r.pk}/interview", no_right).json()
        self.assertTrue(hidden["submitted"])
        self.assertIsNone(hidden["answers"])
        self.assertIsNone(self.get(f"requests/{r.pk}", no_right).json()["interview"]["answers"])
        self.assertEqual(self.get(f"requests/{r.pk}/interview", no_right, answers=1).status_code, 403)
        # analytics: aggregate, and with fewer than 3 responses nothing for an account without the right
        self.assertFalse(self.get("analytics", no_right).json()["interviews"]["shown"])
        self.assertEqual(self.get("analytics").json()["interviews"]["primaryReasons"][0]["reason"], "manager")
        # a role that never set the switch reads them with Edit on the tab (like every recruitment decision); View is
        # not enough
        legacy = self.login({"recruitment": "edit"})
        self.assertIsNotNone(self.get(f"requests/{r.pk}/interview", legacy).json()["answers"])
        viewer = self.login({"recruitment": "view"})
        self.assertIsNone(self.get(f"requests/{r.pk}/interview", viewer).json()["answers"])


# ═════════════════════════════ the full & final settlement ═════════════════════════════


class Settlement(OffboardingBase):
    def test_prepare_fills_from_the_modules_without_writing_payroll(self):
        from .models import Payroll

        r = self.accepted()
        Advance.objects.create(
            employee=self.emp,
            advance_type="term",
            amount=Decimal("50000"),
            status="approved",
            outstanding=Decimal("40000"),
        )
        with mock.patch(PREVIEW, return_value=figures()) as preview:
            res = self.post(f"requests/{r.pk}/settlement/prepare")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(preview.call_count, 2)  # the LWD's month and the one before, both rolled back
        self.assertFalse(Payroll.objects.filter(employee=self.emp).exists())
        body = res.json()
        codes = {i["code"]: i for i in body["items"]}
        from .offboarding.settlement import d2, service_years

        counted, years, _rest = service_years(date(2018, 1, 15), records.effective_lwd(r), "six_months")
        self.assertGreaterEqual(years, 5)
        expected = float(d2(Decimal(15000) * Decimal(15) / Decimal(26) * counted))
        self.assertEqual(codes["gratuity"]["amount"], expected)  # 15/26 x (Basic + DA) x the years counted
        self.assertIn("15 / 26", codes["gratuity"]["basis"])
        loan = codes["loan_recovery"]
        self.assertFalse(loan["confirmed"])  # a suggestion: never deducted until HR confirms it
        self.assertEqual(body["totals"]["deductions"], 3600.0)  # the two months' PF only
        self.assertEqual(body["status"], "draft")
        self.assertTrue(body["wagesDueDate"])
        # submitting with an unconfirmed suggestion is refused; HR confirms (or edits) it first
        self.assertEqual(
            self.post(f"requests/{r.pk}/settlement/advance", {"decision": "submit"}).json()["code"], "unconfirmed_items"
        )
        res = self.put(
            f"requests/{r.pk}/settlement/items",
            {
                "items": [{"id": loan["id"], "amount": "10000", "confirmed": True}],
                "note": "Recover 10,000 now, the rest by the loan schedule",
            },
        )
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.json()["totals"]["deductions"], 13600.0)
        # no amount in any timeline line
        for e in ActivityEntry.objects.filter(module="offboarding", ref_id=r.pk):
            self.assertNotIn("10000", e.title + e.detail)
            self.assertNotIn("₹", e.title + e.detail)

    def test_the_chain_payment_and_the_bank_file(self):
        r = self.accepted()
        with mock.patch(PREVIEW, return_value=figures()):
            self.post(f"requests/{r.pk}/settlement/prepare")
        self.assertEqual(
            self.post(f"requests/{r.pk}/settlement/advance", {"decision": "submit"}).json()["status"], "hr_prepared"
        )
        no_right = self.login(
            {"recruitment": "edit", "employees": "edit", "salary": "edit"}, approvals={"settlement_approve": False}
        )
        self.assertEqual(
            self.post(f"requests/{r.pk}/settlement/advance", {"decision": "approve"}, no_right).status_code, 403
        )
        sent_back = self.post(f"requests/{r.pk}/settlement/advance", {"decision": "reject", "comment": "Recheck PF"})
        self.assertEqual(sent_back.json()["status"], "draft")
        self.post(f"requests/{r.pk}/settlement/advance", {"decision": "submit"})
        self.assertEqual(
            self.post(f"requests/{r.pk}/settlement/paid", {"mode": "bank_transfer"}).json()["code"], "not_approved"
        )
        self.assertEqual(
            self.post(f"requests/{r.pk}/settlement/advance", {"decision": "approve"}).json()["status"],
            "accounts_verified",
        )
        final = self.post(f"requests/{r.pk}/settlement/advance", {"decision": "approve"}).json()
        self.assertEqual((final["status"], final["approved"]), ("management_approved", True))  # the auditor is off
        bank = self.get(f"requests/{r.pk}/settlement/bank-file")
        self.assertEqual(bank.status_code, 200)
        self.assertTrue(bank.content.startswith(b"PK"))
        paid = self.post(f"requests/{r.pk}/settlement/paid", {"mode": "bank_transfer", "ref": "UTR123"}).json()
        self.assertEqual(paid["status"], "paid")
        job = self.jobs(r, email_type="offboarding_payment_confirmation").get()
        self.assertNotIn("net", {k.lower() for k in job.params})
        self.assertFalse(any("₹" in str(v) for v in job.params.values()))

    def test_salary_figures_only_with_salary_access(self):
        r = self.accepted()
        with mock.patch(PREVIEW, return_value=figures()):
            self.post(f"requests/{r.pk}/settlement/prepare")
        no_salary = self.login({"recruitment": "edit"})
        self.assertEqual(self.get(f"requests/{r.pk}/settlement", no_salary).json()["code"], "salary_hidden")
        self.assertEqual(self.post(f"requests/{r.pk}/settlement/prepare", {}, no_salary).status_code, 403)
        detail = self.get(f"requests/{r.pk}", no_salary).json()
        self.assertIsNone(detail["settlement"]["totals"])
        self.assertTrue(all(i["amount"] is None for i in detail["settlement"]["items"]))
        listed = self.get("requests", no_salary).json()["items"][0]["settlement"]
        self.assertIsNone(listed["net"])
        res = self.post(f"requests/{r.pk}/letters", {"templateKeys": ["fnf_statement"]}, no_salary)
        self.assertEqual(res.json()["code"], "salary_hidden")


# ═════════════════════════════ Confirm Employee Separation ═════════════════════════════


class Separation(OffboardingBase):
    def test_validation_then_an_atomic_idempotent_separation(self):
        r = self.accepted()
        res = self.post(f"requests/{r.pk}/separation", {})
        self.assertEqual(res.json()["code"], "validation_failed")
        self.assertIn("lwd_reached", [c["key"] for c in res.json()["checks"]])
        lwd = self.lwd_passed(r)
        self.assertEqual(r.offboarding_stage, "ready_for_separation")
        self.ready(r)
        checks = {c["key"]: c for c in self.get(f"requests/{r.pk}/separation/validation").json()["checks"]}
        self.assertFalse(checks["attendance_reviewed"]["ok"])
        EmployeeLoginSession.objects.create(employee=self.emp, jti="sep-test-jti")
        res = self.post(f"requests/{r.pk}/separation", {"attendanceReviewed": True})
        self.assertEqual(res.status_code, 201, res.content)
        self.assertFalse(res.json()["alreadySeparated"])
        self.emp.refresh_from_db()
        self.assertEqual(self.emp.status, "inactive")
        assignment = EmployeeShiftAssignment.objects.get(employee=self.emp)
        self.assertEqual(assignment.effective_to, lwd)
        self.assertIsNotNone(EmployeeLoginSession.objects.get(jti="sep-test-jti").revoked_at)
        r.refresh_from_db()
        self.assertEqual(r.offboarding_stage, "separated")
        self.assertEqual(
            set(r.offboarding_tasks.values_list("key", flat=True)),
            {"biometric_removal", "id_card", "asset_return", "pf_esi_exit", "form16"},
        )
        keys = set(
            IssuedLetter.objects.filter(ref_id=r.pk, module="offboarding").values_list("template__key", flat=True)
        )
        self.assertTrue({"relieving_letter", "experience_certificate", "service_certificate"} <= keys)
        relieved = self.jobs(r, email_type="offboarding_relieved").get()
        self.assertEqual(relieved.to_emails, "arun.personal@example.test")  # the verified personal email
        self.assertEqual(len(relieved.attachments["letterIds"]), 3)
        # again: nothing done twice
        letters_before = IssuedLetter.objects.filter(ref_id=r.pk, module="offboarding").count()
        again = self.post(f"requests/{r.pk}/separation", {})
        self.assertEqual(again.status_code, 200)
        self.assertTrue(again.json()["alreadySeparated"])
        self.assertEqual(IssuedLetter.objects.filter(ref_id=r.pk, module="offboarding").count(), letters_before)
        self.assertEqual(OffboardingTask.objects.filter(resignation=r).count(), 5)
        # after the separation: no withdrawal, no new last working day
        self.assertEqual(
            self.post(f"requests/{r.pk}/withdrawal", {"action": "request", "reason": "x"}).json()["code"],
            "already_separated",
        )

    def test_pending_clearance_is_allowed_with_a_reason_and_the_email_may_be_waived(self):
        r = self.accepted()
        self.lwd_passed(r)
        self.ready(r)
        ResignationRequest.objects.filter(pk=r.pk).update(personal_email_verified_at=None)
        r.clearance_tasks.filter(dept_key="stores").update(status="pending", decided_at=None)
        body = {"attendanceReviewed": True}
        failing = {c["key"] for c in self.post(f"requests/{r.pk}/separation", body).json()["checks"]}
        self.assertEqual(failing, {"clearance_recorded", "personal_email_verified"})
        res = self.post(
            f"requests/{r.pk}/separation",
            {
                **body,
                "clearanceNote": "Stores dispute: handled with the dues",
                "waivers": {"personal_email_verified": "No personal email given"},
            },
        )
        self.assertEqual(res.status_code, 201, res.content)
        r.refresh_from_db()
        self.assertEqual(r.separation_checks["clearanceNote"], "Stores dispute: handled with the dues")
        # the department can still record it afterwards
        stores = r.clearance_tasks.get(dept_key="stores")
        self.assertEqual(self.post(f"requests/{r.pk}/clearance/{stores.pk}", {"status": "cleared"}).status_code, 200)

    def test_a_department_head_is_blocked_until_reassigned_or_reassign_later(self):
        own = DepartmentManager.objects.create(employee=self.emp)
        other = Department.objects.create(name="QA", branch=self.branch)
        ManagerDepartmentAssignment.objects.create(manager=own, department=other)
        r = self.accepted()
        self.lwd_passed(r)
        self.ready(r)
        res = self.post(f"requests/{r.pk}/separation", {"attendanceReviewed": True})
        failing = {c["key"]: c for c in res.json()["checks"]}
        self.assertEqual(set(failing), {"hod_responsibilities"})
        self.assertIn("QA", failing["hod_responsibilities"]["detail"])
        res = self.post(f"requests/{r.pk}/separation", {"attendanceReviewed": True, "reassignLater": True})
        self.assertEqual(res.status_code, 201, res.content)
        task = OffboardingTask.objects.get(resignation=r, key="reassign_hod")
        self.assertIn("QA", task.notes)

    def test_the_approval_right_and_completion(self):
        r = self.accepted()
        self.lwd_passed(r)
        self.ready(r)
        no_right = self.login({"recruitment": "edit"}, approvals={"separation_confirm": False})
        res = self.post(f"requests/{r.pk}/separation", {"attendanceReviewed": True}, no_right)
        self.assertEqual((res.status_code, res.json()["code"]), (403, "approval_not_permitted"))
        self.assertEqual(self.post(f"requests/{r.pk}/complete").json()["code"], "not_separated")
        self.post(f"requests/{r.pk}/separation", {"attendanceReviewed": True})
        self.assertEqual(self.post(f"requests/{r.pk}/complete").json()["code"], "settlement_pending")
        res = self.post(f"requests/{r.pk}/complete", {"reason": "Settlement paid outside the HRMS"})
        self.assertEqual(res.status_code, 200, res.content)
        r.refresh_from_db()
        self.assertEqual(r.offboarding_stage, "completed")
        self.assertTrue(self.jobs(r, email_type="offboarding_farewell").exists())
        self.assertTrue(IssuedLetter.objects.filter(ref_id=r.pk, template__key="farewell_letter").exists())


# ═════════════════════════════ offline registration, permissions, branch scope ═════════════════════════════


class AccessAndOffline(OffboardingBase):
    def test_hr_registers_an_offline_resignation_with_evidence(self):
        body = {
            "employeeId": self.emp.id,
            "reason": "Personal",
            "submittedOn": (ist_today() - timedelta(days=2)).isoformat(),
        }
        res = self.client.post(f"{BASE}/requests", body, **self.hr)
        self.assertEqual(res.json()["code"], "evidence")
        res = self.client.post(
            f"{BASE}/requests", {**body, "evidence": SimpleUploadedFile("letter.pdf", PDF)}, **self.hr
        )
        self.assertEqual(res.status_code, 201, res.content)
        request = res.json()["request"]
        self.assertEqual(
            (request["source"], request["status"], request["stage"]), ("hr_offline", "pending", "under_review")
        )
        self.assertEqual(request["notice"]["computed"], (ist_today() + timedelta(days=28)).isoformat())
        self.assertTrue(res.json()["request"]["evidence"])
        dup = self.client.post(f"{BASE}/requests", {**body, "evidence": SimpleUploadedFile("l.pdf", PDF)}, **self.hr)
        self.assertEqual(dup.json()["code"], "open_resignation")

    def test_branch_scope_and_view_only(self):
        r = self.accepted()
        other_branch = self.login({"recruitment": "edit"}, branch=self.other_branch)
        self.assertEqual(self.get(f"requests/{r.pk}", other_branch).status_code, 404)
        self.assertEqual(self.get("requests", other_branch).json()["total"], 0)
        own_branch = self.login({"recruitment": "edit"}, branch=self.branch)
        self.assertEqual(self.get(f"requests/{r.pk}", own_branch).status_code, 200)
        self.assertEqual(self.put("settings", {"defaultNoticeDays": 45}, own_branch).json()["code"], "branch_scope")
        viewer = self.login({"recruitment": "view"})
        self.assertEqual(self.get(f"requests/{r.pk}", viewer).status_code, 200)
        self.assertEqual(
            self.post(f"requests/{r.pk}/lwd", {"date": "2027-01-01", "reason": "x"}, viewer).status_code, 403
        )
        hidden_tab = self.login(
            {
                "recruitment": "edit",
                "recruitment.resignations.settlement": "hidden",
                "employees": "edit",
                "salary": "edit",
            }
        )
        self.assertEqual(self.get(f"requests/{r.pk}/settlement", hidden_tab).status_code, 403)

    def test_settings_round_trip(self):
        res = self.put(
            "settings",
            {
                "defaultNoticeDays": 45,
                "noticeBasis": "working",
                "requireMdApproval": True,
                "reminderOffsets": {"handover": 10},
                "exitPortalDays": 120,
                "settlementChain": [{"key": "auditor", "enabled": True, "email": "audit@example.test"}],
                "lettersOnSeparation": ["relieving_letter"],
            },
        )
        self.assertEqual(res.status_code, 200, res.content)
        body = res.json()
        self.assertEqual(
            (body["defaultNoticeDays"], body["noticeBasis"], body["requireMdApproval"]), (45, "working", True)
        )
        self.assertEqual(body["reminderOffsets"]["handover"], 10)
        self.assertEqual([s["key"] for s in body["settlementChain"]], ["accounts", "auditor", "management"])
        self.assertEqual(self.put("settings", {"earlyReleaseRight": "nope"}).json()["code"], "earlyReleaseRight")
        self.assertEqual(self.put("settings", {"lettersOnAccept": ["offer_letter"]}).json()["code"], "lettersOnAccept")


# ═════════════════════════════ the queue handler ═════════════════════════════


class QueueHandler(OffboardingBase):
    def test_reminders_stop_once_their_step_is_done_and_no_email_carries_an_amount(self):
        r = self.accepted()
        handover = self.jobs(r, email_type="offboarding_handover_reminder").get()
        ExitHandover.objects.create(resignation=r, summary="Done", submitted_at=timezone.now())
        decision = automation.handle(handover)
        self.assertFalse(decision.send)
        with mock.patch(PREVIEW, return_value=figures()):
            self.post(f"requests/{r.pk}/settlement/prepare")
        # send everything due now through the queue (SMTP is patched)
        summary = queue.tick()
        self.assertGreaterEqual(summary["sent"], 2)  # the acknowledgement and the acceptance (reviews: skipped)
        for log in EmailMessageLog.objects.filter(ref_type="resignation", ref_id=r.pk):
            self.assertNotIn("₹", log.message_text or "")
        ack = EmailMessageLog.objects.filter(email_type="offboarding_acknowledgement", ref_id=r.pk).get()
        self.assertIn(r.ref_no, ack.subject)
        self.assertEqual(ack.attachments.count(), 1)  # the acknowledgement letter
        request = EmailMessageLog.objects.filter(email_type="offboarding_clearance_request").first()
        self.assertIsNone(request)  # 7 days before the last working day: not due yet

    def test_everything_waiting_stops_on_withdrawal(self):
        r = self.accepted()
        job = self.jobs(r, email_type="offboarding_exit_interview").get()
        ResignationRequest.objects.filter(pk=r.pk).update(withdrawn_at=timezone.now())
        self.assertFalse(automation.handle(job).send)

    def test_the_stage_moves_when_the_last_working_day_comes(self):
        r = self.accepted()
        ResignationRequest.objects.filter(pk=r.pk).update(confirmed_lwd=ist_today(), last_working_date=ist_today())
        checklist = self.jobs(r, email_type="offboarding_exit_checklist").get()
        automation.handle(checklist)
        r.refresh_from_db()
        self.assertEqual(r.offboarding_stage, "ready_for_separation")
        self.assertEqual(FinalSettlement.objects.filter(resignation=r).count(), 0)
