"""Staff Onboarding (Phase 2, 2026-11-28; api/onboarding/, migration 0198): registration, the email plan and its handler,
verification and corrections, employment + salary, letters, the final checklist, Insert into HRMS (atomic, idempotent,
approval right), cancel / reopen, branch scope, permissions, encryption and the audited reveal.

smtplib is patched for every test (no test talks to a mail server); the portal side is tests_onboarding_portal.py.
"""

import io
from datetime import time, timedelta
from unittest import mock

from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import IntegrityError, transaction
from django.test import TestCase, override_settings
from django.utils import timezone

from .clock import ist_today
from .hr_automation import letters, queue, variables
from .jwt_utils import sign_token
from .models import (
    AuditLog,
    AutomationJob,
    Branch,
    Department,
    DepartmentManager,
    Designation,
    EmailMessageLog,
    Employee,
    EmployeeDocument,
    EmployeeShiftAssignment,
    HrAutomationSettings,
    HRUser,
    IssuedLetter,
    ManagerDepartmentAssignment,
    ManagerEmployeeAssignment,
    OnboardingCandidate,
    OnboardingDocument,
    OnboardingSettings,
    PayrollSettings,
    PortalLink,
    Role,
    ShiftTemplate,
)
from .onboarding import automation, crypto, records
from .onboarding import portal_service as ps

SMTP = "api.email_service.smtplib.SMTP"
BASE = "/api/onboarding"
PDF = b"%PDF-1.4 a tiny onboarding test pdf\n%%EOF"


def png_bytes(size=(60, 60)) -> bytes:
    from PIL import Image

    out = io.BytesIO()
    Image.new("RGB", size, (200, 120, 40)).save(out, format="PNG")
    return out.getvalue()


def bearer(user: HRUser) -> dict:
    return {"HTTP_AUTHORIZATION": f"Bearer {sign_token({'role': 'hr', 'hrUserId': user.id, 'name': user.username})}"}


def upload(name, content):
    return SimpleUploadedFile(name, content)


@override_settings(EMAIL_ALLOW_SENDING=True)
class OnboardingBase(TestCase):
    def setUp(self):
        self.smtp = mock.patch(SMTP).start()
        mock.patch("api.email_service.smtplib.SMTP_SSL").start()
        self.addCleanup(mock.patch.stopall)
        automation.register()  # tests_hr_automation clears the queue handlers between its tests
        ps_row = PayrollSettings.get()
        for field, value in dict(
            smtp_host="smtp.gmail.com",
            smtp_port=587,
            smtp_username="hr@example.test",
            smtp_password="app-password-1234",
            smtp_from_email="hr@example.test",
            company_name="Acme Mills",
        ).items():
            setattr(ps_row, field, value)
        ps_row.save()
        HrAutomationSettings.objects.update_or_create(pk=1, defaults={"hr_notify_emails": "hrteam@example.test"})
        self.admin = HRUser.objects.create(username="onb_admin", password_hash="x", is_super_admin=True)
        self.hr = bearer(self.admin)
        self.branch = Branch.objects.create(name="Onb Head Office", code="ONBHO", is_head_office=True)
        self.other_branch = Branch.objects.create(name="Onb Unit 2", code="ONBU2")
        self.dept = Department.objects.create(name="IT", branch=self.branch)
        self.desig = Designation.objects.create(title="Application Developer", department=self.dept)
        self.prod_dept = Department.objects.create(name="Cutting", branch=self.branch, category="production")
        self.other_dept = Department.objects.create(name="Accounts", branch=self.branch)
        self.shift = ShiftTemplate.objects.create(
            name="General", branch=self.branch, shift_type="staff", start_time=time(9), end_time=time(18)
        )
        self.hod = Employee.objects.create(
            employee_code="HOD1", first_name="Suresh", last_name="Kumar", status="active", branch=self.branch,
            department=self.dept,
        )  # fmt: skip
        self.hod_dm = DepartmentManager.objects.create(employee=self.hod)
        ManagerDepartmentAssignment.objects.create(manager=self.hod_dm, department=self.dept)
        self.other_hod = Employee.objects.create(
            employee_code="HOD2", first_name="Meena", last_name="R", status="active", branch=self.branch,
            department=self.other_dept,
        )  # fmt: skip
        self.other_dm = DepartmentManager.objects.create(employee=self.other_hod)
        letters.ensure_defaults()

    # ── helpers ──

    def login(self, permissions, branch=None, approvals=None):
        role = Role.objects.create(
            name=f"ONB role {Role.objects.count()}", permissions=permissions, approvals=approvals
        )
        user = HRUser.objects.create(
            username=f"onb_{HRUser.objects.count()}", password_hash="x", role=role, category="admin", branch=branch
        )
        return bearer(user)

    def post(self, path, body=None, headers=None):
        return self.client.post(f"{BASE}/{path}", body or {}, content_type="application/json", **(headers or self.hr))

    def put(self, path, body, headers=None):
        return self.client.put(f"{BASE}/{path}", body, content_type="application/json", **(headers or self.hr))

    def patch(self, path, body, headers=None):
        return self.client.patch(f"{BASE}/{path}", body, content_type="application/json", **(headers or self.hr))

    def get(self, path, headers=None, **params):
        return self.client.get(f"{BASE}/{path}", params, **(headers or self.hr))

    def body(self, **overrides):
        data = {
            "firstName": "Arun",
            "lastName": "Kumar",
            "email": "arun@example.test",
            "phone": "98765 43210",
            "proposedEmployeeCode": "30085",
            "branchId": self.branch.pk,
            "departmentId": self.dept.pk,
            "designationId": self.desig.pk,
            "recruitmentSource": "naukri",
            "experienceType": "fresher",
            "expectedJoiningDate": (ist_today() + timedelta(days=10)).isoformat(),
        }
        data.update(overrides)
        return data

    def register(self, headers=None, **overrides):
        r = self.post("candidates", self.body(**overrides), headers=headers)
        self.assertEqual(r.status_code, 201, r.content)
        return OnboardingCandidate.objects.get(pk=r.json()["candidate"]["id"])

    def reload(self, c):
        return OnboardingCandidate.objects.select_related("branch", "department", "designation").get(pk=c.pk)

    def fill(self, c):
        """The candidate completes every required step and uploads the mandatory documents (fresher)."""
        c = self.reload(c)
        ps.save_section(c, "personal", {"fullName": "Arun Kumar", "dateOfBirth": "1998-04-02", "gender": "male",
                                        "fatherOrSpouseName": "Kumar", "bloodGroup": "O+"})  # fmt: skip
        ps.save_section(c, "contact", {
            "mobile": "9876543210",
            "personalEmail": "arun.personal@example.test",
            "currentAddress": {"line1": "12 Mill Road", "city": "Tirupur", "state": "Tamil Nadu", "pincode": "641601"},
            "permanentSame": True,
        })  # fmt: skip
        ps.save_section(c, "emergency", {"name": "Lakshmi", "relation": "Mother", "phone": "9876500000"})
        ps.save_section(c, "education", {"items": [{"level": "ug", "course": "B.Sc", "institution": "PSG",
                                                    "yearOfPassing": 2020}]})  # fmt: skip
        ps.save_section(c, "bank", {"accountHolder": "Arun Kumar", "bankName": "SBI", "accountNumber": "123456789012",
                                    "ifsc": "sbin0001234"})  # fmt: skip
        ps.save_section(c, "statutory", {"aadhaarNumber": "1234 5678 9012", "panNumber": "abcde1234f",
                                         "uanNumber": "100200300400"})  # fmt: skip
        for doc in records.current_documents(c):
            if records.applicable(doc) and doc.requirement == "mandatory":
                content = png_bytes() if doc.doc_type == "photo" else PDF
                name = "photo.png" if doc.doc_type == "photo" else f"{doc.doc_type}.pdf"
                ps.upload_document(c, doc.doc_type, upload(name, content))
        return self.reload(c)

    def submit(self, c):
        return ps.submit(self.reload(c))

    def verify_all(self, c):
        c = self.reload(c)
        items = [{"kind": "section", "key": s.key, "decision": "verified"} for s in c.sections.all()
                 if records.section_applicable(c, s.key)]  # fmt: skip
        items += [{"kind": "document", "id": d.pk, "decision": "verified"} for d in records.current_documents(c)
                  if d.file and d.status != "verified"]  # fmt: skip
        r = self.post(f"candidates/{c.pk}/review", {"items": items})
        self.assertEqual(r.status_code, 200, r.content)
        return self.reload(c)

    def to_verified(self, **overrides):
        c = self.register(**overrides)
        self.fill(c)
        self.submit(c)
        return self.verify_all(c)

    def to_ready(self, **overrides):
        c = self.to_verified(**overrides)
        r = self.put(f"candidates/{c.pk}/employment", {"salaryAmount": 30000, "shiftId": self.shift.pk,
                                                       "probationMonths": 6})  # fmt: skip
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(self.post(f"candidates/{c.pk}/confirm-salary").status_code, 200)
        r = self.post(f"candidates/{c.pk}/letters", {"send": True})
        self.assertEqual(r.status_code, 200, r.content)
        c = self.reload(c)
        for letter in records.active_letters(c):
            if letter.requires_ack:
                ps.acknowledge(c, letter.pk, {"accepted": True, "name": "Arun Kumar"}, "1.2.3.4")
        r = self.post(f"candidates/{c.pk}/confirm-joining", {"actualJoiningDate": ist_today().isoformat()})
        self.assertEqual(r.status_code, 200, r.content)
        c = self.reload(c)
        self.assertEqual(c.status, "ready_for_approval", [v for v in records.validation(c) if not v["ok"]])
        return c

    def jobs(self, c, **filters):
        return AutomationJob.objects.filter(ref_type="onboarding_candidate", ref_id=c.pk, **filters)


# ─────────────────────────── registration ───────────────────────────


class Registration(OnboardingBase):
    def test_save_and_start_onboarding(self):
        r = self.post("candidates", self.body())
        self.assertEqual(r.status_code, 201, r.content)
        body = r.json()
        cand = body["candidate"]
        year = ist_today().year
        self.assertEqual(cand["refNo"], f"ONB-{year}-0001")
        self.assertEqual((cand["status"], cand["proposedEmployeeCode"], cand["phone"]), ("registered", "30085",
                                                                                          "9876543210"))  # fmt: skip
        self.assertEqual(cand["submissionDeadline"], (ist_today() + timedelta(days=3)).isoformat())
        docs = {d["key"]: d for d in body["documents"]}
        self.assertEqual(len(docs), 15)
        self.assertEqual(docs["photo"]["requirement"], "mandatory")
        self.assertEqual(docs["experience_certificate"]["requirement"], "not_applicable")
        self.assertEqual([s["key"] for s in body["sections"]], ["personal", "emergency", "education", "experience",
                                                                 "bank", "statutory"])  # fmt: skip
        self.assertFalse(next(s for s in body["sections"] if s["key"] == "experience")["applicable"])
        self.assertTrue(body["portal"]["linkActive"])
        self.assertEqual(body["employment"]["defaultReportingManager"]["code"], "HOD1")
        self.assertEqual(len(body["validation"]), 10)
        c = OnboardingCandidate.objects.get(pk=cand["id"])
        self.assertIn("/onboarding/", automation.portal_url(c))
        self.assertNotIn(automation.portal_url(c).rsplit("/", 1)[1], c.portal_link_enc)
        types = dict(self.jobs(c).values_list("email_type", "stage"))
        self.assertEqual(
            types,
            {
                "onboarding_invitation": "invitation",
                "onboarding_reminder": "submission",
                "onboarding_deadline_reminder": "submission",
                "onboarding_overdue_hr": "submission",
                "onboarding_joining_reminder": "joining",
            },
        )
        overdue = self.jobs(c).get(email_type="onboarding_overdue_hr")
        self.assertEqual(overdue.to_emails, "hrteam@example.test")
        self.assertEqual(overdue.due_at, automation.day_end(c.submission_deadline))
        deadline = self.jobs(c).get(email_type="onboarding_deadline_reminder")
        self.assertEqual(deadline.due_at, automation.day_end(c.submission_deadline) - timedelta(hours=24))
        joining = self.jobs(c).get(email_type="onboarding_joining_reminder")
        self.assertEqual(joining.due_at, automation.at_time(c.expected_joining_date - timedelta(days=1)))
        self.assertEqual(self.jobs(c, status="scheduled").count(), 5)

    def test_document_overrides_and_experienced(self):
        c = self.register(experienceType="experienced", documents=[{"key": "aadhaar", "requirement": "mandatory"}])
        docs = {d.doc_type: d.requirement for d in records.current_documents(c)}
        self.assertEqual((docs["aadhaar"], docs["experience_certificate"]), ("mandatory", "mandatory"))
        r = self.patch(f"candidates/{c.pk}", {"experienceType": "fresher"})
        self.assertEqual(r.status_code, 200, r.content)
        docs = {d.doc_type: d.requirement for d in records.current_documents(self.reload(c))}
        self.assertEqual((docs["aadhaar"], docs["experience_certificate"]), ("mandatory", "not_applicable"))
        bad = self.post("candidates", self.body(email="b@example.test", phone="9000000001", proposedEmployeeCode="X1",
                                                documents=[{"key": "nope", "requirement": "mandatory"}]))  # fmt: skip
        self.assertEqual(bad.json()["code"], "documents")

    def test_validations_code_taken_reserved_and_duplicate(self):
        self.assertEqual(self.post("candidates", self.body(firstName="")).json()["code"], "firstName")
        self.assertEqual(self.post("candidates", self.body(email="nope")).json()["code"], "invalid_email")
        self.assertEqual(self.post("candidates", self.body(phone="12345")).json()["code"], "phone")
        r = self.post("candidates", self.body(proposedEmployeeCode="HOD1"))
        self.assertEqual((r.status_code, r.json()["code"]), (409, "code_taken"))
        self.assertIn("Suresh", r.json()["reason"])
        r = self.post("candidates", self.body(departmentId=self.prod_dept.pk))
        self.assertEqual(r.json()["code"], "staff_only")
        first = self.register()
        r = self.post("candidates", self.body(email="other@example.test", phone="9123456789"))
        self.assertEqual((r.status_code, r.json()["code"]), (409, "code_taken"))
        self.assertIn(first.ref_no, r.json()["reason"])
        r = self.post("candidates", self.body(proposedEmployeeCode="30086"))
        self.assertEqual((r.status_code, r.json()["code"], r.json()["refNo"]), (409, "duplicate", first.ref_no))
        r = self.post("candidates", self.body(proposedEmployeeCode="30086", email="x@example.test"))
        self.assertEqual(r.json()["code"], "duplicate")  # the same mobile number
        self.assertEqual(self.get("candidates/check-code", code="30085").json()["available"], False)
        self.assertEqual(self.get("candidates/check-code", code="30099").json(), {"available": True, "reason": ""})
        self.assertTrue(self.get("candidates/check-code", code="30085", candidateId=first.pk).json()["available"])
        # a cancelled candidate frees the code and the address
        self.post(f"candidates/{first.pk}/cancel", {"reason": "Declined the offer"})
        self.assertEqual(self.post("candidates", self.body()).status_code, 201)

    def test_rejoining_is_a_warning_not_a_block(self):
        Employee.objects.create(employee_code="OLD7", first_name="Arun", last_name="K", phone="+91 98765-43210",
                                status="inactive", branch=self.branch)  # fmt: skip
        c = self.register()
        detail = self.get(f"candidates/{c.pk}").json()
        self.assertEqual(detail["rejoining"]["employeeCode"], "OLD7")
        self.assertEqual(detail["rejoining"]["matchedOn"], "phone")
        self.assertTrue(detail["candidate"]["rejoining"])

    def test_list_filters_counts_and_overview(self):
        a = self.register()
        b = self.register(email="b@example.test", phone="9000000002", proposedEmployeeCode="30090", firstName="Bala")
        OnboardingCandidate.objects.filter(pk=b.pk).update(overdue=True)
        body = self.get("candidates").json()
        self.assertEqual((body["total"], body["counts"]["registered"], body["counts"]["overdue"]), (2, 2, 1))
        self.assertEqual([i["id"] for i in self.get("candidates", q="bala").json()["items"]], [b.pk])
        self.assertEqual([i["id"] for i in self.get("candidates", status="overdue").json()["items"]], [b.pk])
        self.assertEqual(self.get("candidates", overdue="1").json()["total"], 1)
        self.assertIn("progress", body["items"][0])
        self.assertEqual(body["items"][0]["nextEmail"]["emailType"], "onboarding_invitation")
        overview = self.get("overview").json()
        self.assertEqual((overview["tiles"]["total"], overview["tiles"]["awaitingSubmission"]), (2, 2))
        self.assertEqual(overview["tiles"]["overdue"], 1)
        self.assertTrue(overview["upcomingEmails"])
        self.assertEqual(overview["upcomingEmails"][0]["candidateRefNo"], a.ref_no)
        self.assertTrue(any(e["event"] == "registered" for e in overview["recentActivity"]))


# ─────────────────────────── the email plan and its handler ───────────────────────────


class Automation(OnboardingBase):
    def test_the_invitation_is_sent_and_moves_the_status(self):
        c = self.register()
        summary = queue.tick()
        self.assertEqual(summary["sent"], 1, summary)
        c = self.reload(c)
        self.assertEqual(c.status, "invitation_sent")
        self.assertIsNotNone(c.invited_at)
        log = EmailMessageLog.objects.get(email_type="onboarding_invitation")
        self.assertEqual((log.ref_type, log.ref_id, log.to_emails), ("onboarding_candidate", c.pk, "arun@example.test"))
        self.assertIn(c.ref_no, log.message_text)
        self.assertIn(automation.portal_url(c), log.message_text)
        self.assertIn("Passport-size photograph", log.message_text)
        self.assertIn("Application Developer", log.message_text)
        self.assertEqual(log.subject, "Welcome to Acme Mills – Complete Your Employee Onboarding")
        self.assertEqual(self.reload(c).stage_history[-1]["status"], "invitation_sent")

    def test_reminders_stop_once_submitted_and_overdue_flags(self):
        c = self.register()
        queue.tick()  # the invitation
        self.jobs(c, email_type="onboarding_reminder").update(due_at=timezone.now() - timedelta(minutes=1))
        OnboardingCandidate.objects.filter(pk=c.pk).update(status="submitted")
        queue.tick()
        reminder = self.jobs(c, email_type="onboarding_reminder").get()
        self.assertEqual((reminder.status, reminder.last_error), ("skipped", "The form was already submitted."))
        OnboardingCandidate.objects.filter(pk=c.pk).update(status="in_progress")
        self.jobs(c, email_type="onboarding_overdue_hr").update(due_at=timezone.now() - timedelta(minutes=1))
        queue.tick()
        overdue = self.jobs(c, email_type="onboarding_overdue_hr").get()
        self.assertEqual(overdue.status, "sent")
        self.assertEqual(overdue.sent_log.to_emails, "hrteam@example.test")
        self.assertIn("marked overdue", overdue.sent_log.message_text)
        self.assertTrue(self.reload(c).overdue)

    def test_a_new_deadline_replans_and_cancel_stops_everything(self):
        c = self.register()
        old = set(self.jobs(c, stage="submission", status="scheduled").values_list("event_key", flat=True))
        new_deadline = ist_today() + timedelta(days=6)
        r = self.patch(f"candidates/{c.pk}", {"submissionDeadline": new_deadline.isoformat()})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(set(self.jobs(c, event_key__in=old).values_list("status", flat=True)), {"cancelled"})
        overdue = self.jobs(c, stage="submission", status="scheduled", email_type="onboarding_overdue_hr").get()
        self.assertEqual(overdue.due_at, automation.day_end(new_deadline))
        self.assertEqual(self.patch(f"candidates/{c.pk}", {"submissionDeadline": "2020-01-01"}).status_code, 400)
        r = self.post(f"candidates/{c.pk}/cancel", {"reason": ""})
        self.assertEqual(r.json()["code"], "reason")
        r = self.post(f"candidates/{c.pk}/cancel", {"reason": "Took another offer", "didNotJoin": True})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["candidate"]["status"], "did_not_join")
        self.assertFalse(self.jobs(c, status="scheduled").exists())
        self.assertFalse(PortalLink.objects.filter(ref_id=c.pk, revoked_at__isnull=True).exists())
        self.assertEqual(self.patch(f"candidates/{c.pk}", {"notes": "x"}).json()["code"], "closed")
        # reopen: a new link and the invitation again
        r = self.post(f"candidates/{c.pk}/reopen")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["candidate"]["status"], "registered")
        self.assertTrue(r.json()["portal"]["linkActive"])
        self.assertEqual(self.jobs(c, status="scheduled", email_type="onboarding_invitation").count(), 1)

    def test_resend_invitation_revokes_the_old_link(self):
        c = self.register()
        first = automation.active_link(c)
        r = self.post(f"candidates/{c.pk}/resend-invitation")
        self.assertEqual(r.status_code, 200, r.content)
        first.refresh_from_db()
        self.assertIsNotNone(first.revoked_at)
        self.assertEqual(self.jobs(c, email_type="onboarding_invitation").count(), 2)
        queue.tick()
        statuses = dict(self.jobs(c, email_type="onboarding_invitation").values_list("event_key", "status"))
        self.assertEqual(statuses[f"onboarding:{c.pk}:invitation:L{first.pk}"], "skipped")  # the old link's
        self.assertIn("sent", statuses.values())

    def test_variables_for_letters_and_compose(self):
        c = self.register()
        values = variables.context("onboarding", "onboarding_candidate", c.pk)
        self.assertEqual((values["candidate_name"], values["onboarding_id"], values["employee_code"]), (
            "Arun Kumar", c.ref_no, "30085"
        ))  # fmt: skip
        self.assertEqual((values["department"], values["unit"], values["company_name"]), ("IT", "HO", "Acme Mills"))
        self.assertEqual(values["reporting_manager"], "Suresh Kumar")
        names = [v["name"] for v in self.client.get("/api/hr-automation/variables",
                                                    {"module": "onboarding", "refType": "onboarding_candidate"},
                                                    **self.hr).json()]  # fmt: skip
        self.assertIn("portal_link", names)
        self.assertIn("probation_period", names)

    def test_a_disabled_automation_plans_nothing_but_hr_can_resend(self):
        OnboardingSettings.objects.update_or_create(pk=1, defaults={"enabled": False})
        c = self.register()
        self.assertFalse(self.jobs(c).exists())
        self.post(f"candidates/{c.pk}/resend-invitation")
        self.assertEqual(self.jobs(c, email_type="onboarding_invitation").count(), 1)


# ─────────────────────────── verification and corrections ───────────────────────────


class Verification(OnboardingBase):
    def test_submit_review_correct_only_rejected_and_resubmit(self):
        c = self.register()
        self.fill(c)
        self.submit(c)
        c = self.reload(c)
        self.assertEqual(c.status, "submitted")
        self.assertEqual(
            set(self.jobs(c, stage="review").values_list("email_type", flat=True)),
            {"onboarding_submitted", "onboarding_review_hr"},
        )
        self.assertFalse(self.jobs(c, stage="submission", status="scheduled").exists())
        bank_doc = c.documents.get(doc_type="bank_proof", superseded=False)
        items = [{"kind": "section", "key": s, "decision": "verified"} for s in ("personal", "emergency", "education",
                                                                                  "bank", "statutory")]  # fmt: skip
        items.append({"kind": "document", "id": bank_doc.pk, "decision": "correction"})
        self.assertEqual(self.post(f"candidates/{c.pk}/review", {"items": items}).json()["code"], "reason")
        items[-1]["reason"] = "The passbook photo is not clear"
        r = self.post(f"candidates/{c.pk}/review", {"items": items})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["candidate"]["status"], "under_verification")
        self.assertTrue(r.json()["allowedActions"]["requestCorrections"])
        r = self.post(f"candidates/{c.pk}/request-corrections", {"message": "Please upload a clear copy."})
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual(body["candidate"]["status"], "correction_required")
        self.assertEqual(body["corrections"][0]["items"][0]["key"], "bank_proof")
        correction_jobs = set(self.jobs(c, stage="correction").values_list("email_type", flat=True))
        self.assertEqual(correction_jobs, {"onboarding_correction", "onboarding_correction_reminder",
                                           "onboarding_overdue_hr"})  # fmt: skip
        c = self.reload(c)
        state = ps.state(c)
        editable = {d["key"]: d["editable"] for d in state["documents"]}
        self.assertTrue(editable["bank_proof"])
        self.assertFalse(editable["resume"])
        self.assertFalse(any(s["editable"] for s in state["sections"]))
        self.assertEqual(state["corrections"][0]["reason"], "The passbook photo is not clear")
        queue.tick()
        log = EmailMessageLog.objects.get(email_type="onboarding_correction")
        self.assertIn("The passbook photo is not clear", log.message_text)
        self.assertIn("Please upload a clear copy.", log.message_text)
        self.assertEqual(c.corrections.get().email_log_id, log.pk)
        ps.upload_document(c, "bank_proof", upload("passbook2.pdf", PDF))
        self.submit(c)
        c = self.reload(c)
        self.assertEqual(c.status, "resubmitted")
        self.assertIsNotNone(c.corrections.get().resolved_at)
        versions = c.documents.filter(doc_type="bank_proof").order_by("version")
        self.assertEqual([(v.version, v.superseded) for v in versions], [(1, True), (2, False)])
        self.assertEqual(versions[0].remark, "The passbook photo is not clear")  # the history keeps HR's reason
        self.assertIn("onboarding_resubmitted_hr", set(self.jobs(c).values_list("email_type", flat=True)))
        self.assertEqual(self.jobs(c, stage="correction", status="scheduled").count(), 0)
        c = self.verify_all(c)
        self.assertEqual(c.status, "verified")
        self.assertIsNotNone(c.verified_at)
        detail = self.get(f"candidates/{c.pk}").json()
        doc = next(d for d in detail["documents"] if d["key"] == "bank_proof")
        self.assertEqual((doc["version"], len(doc["versions"])), (2, 1))
        self.assertEqual(self.client.get(doc["versions"][0]["url"], **self.hr).status_code, 200)
        self.assertTrue([s for s in detail["stageDurations"] if s["status"] == "correction_required"])

    def test_review_needs_a_submitted_form_and_a_file(self):
        c = self.register()
        r = self.post(
            f"candidates/{c.pk}/review", {"items": [{"kind": "section", "key": "bank", "decision": "verified"}]}
        )
        self.assertEqual((r.status_code, r.json()["code"]), (409, "not_submitted"))
        self.fill(c)
        self.submit(c)
        aadhaar = self.reload(c).documents.get(doc_type="aadhaar")
        r = self.post(f"candidates/{c.pk}/review", {"items": [{"kind": "document", "id": aadhaar.pk,
                                                               "decision": "verified"}]})  # fmt: skip
        self.assertEqual(r.json()["code"], "no_file")
        r = self.post(f"candidates/{c.pk}/review", {"items": [{"kind": "document", "id": aadhaar.pk,
                                                               "decision": "waived"}]})  # fmt: skip
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.post(f"candidates/{c.pk}/request-corrections").json()["code"], "nothing_to_correct")

    def test_request_an_extra_document_opens_only_it(self):
        c = self.register()
        self.fill(c)
        self.submit(c)
        r = self.post(
            f"candidates/{c.pk}/request-document", {"label": "Driving licence", "reason": "For the driver role"}
        )
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual(body["candidate"]["status"], "correction_required")
        extra = next(d for d in body["documents"] if d["label"] == "Driving licence")
        self.assertTrue(extra["requestedExtra"])
        self.assertEqual(extra["key"], "extra_driving_licence")
        state = ps.state(self.reload(c))
        editable = [d["key"] for d in state["documents"] if d["editable"]]
        self.assertEqual(editable, ["extra_driving_licence"])

    def test_sensitive_numbers_are_encrypted_masked_and_revealed_with_an_audit(self):
        c = self.register()
        self.fill(c)
        c = self.reload(c)
        self.assertNotIn("123456789012", c.personal.aadhaar_number + c.bank.account_number)
        self.assertEqual(crypto.decrypt(c.personal.aadhaar_number), "123456789012")
        self.assertEqual(crypto.decrypt(c.personal.pan_number), "ABCDE1234F")
        detail = self.get(f"candidates/{c.pk}").json()
        self.assertEqual(detail["statutory"]["aadhaarNumber"], "XXXX XXXX 9012")
        self.assertEqual(detail["bank"]["accountNumber"], "XXXX XXXX 9012")
        self.assertNotIn("123456789012", str(detail))
        r = self.post(f"candidates/{c.pk}/reveal", {"field": "account"})
        self.assertEqual(r.json(), {"field": "account", "value": "123456789012"})
        self.assertEqual(r["Cache-Control"], "private, no-store")
        audit = AuditLog.objects.filter(module="onboarding", action="reveal").get()
        self.assertNotIn("123456789012", audit.record_description or "")
        self.assertIn("Bank account number viewed", audit.record_description)
        self.assertEqual(self.post(f"candidates/{c.pk}/reveal", {"field": "salary"}).json()["code"], "field")
        viewer = self.login({"recruitment": "view"})
        self.assertEqual(self.post(f"candidates/{c.pk}/reveal", {"field": "pan"}, headers=viewer).status_code, 403)


# ─────────────────────────── employment, letters, joining ───────────────────────────


class EmploymentAndLetters(OnboardingBase):
    def test_salary_split_confirmation_and_the_salary_gate(self):
        c = self.to_verified()
        r = self.post(f"candidates/{c.pk}/letters", {"templateKeys": ["offer_letter"]})
        self.assertEqual((r.status_code, r.json()["code"]), (409, "salary_not_confirmed"))
        r = self.put(f"candidates/{c.pk}/employment", {"salaryAmount": 30000})
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual(body["salaryBreakup"]["basic"], 5000.0)  # 15,000 / 3
        self.assertFalse(body["salaryConfirmed"])
        self.assertEqual(self.post(f"candidates/{c.pk}/confirm-salary").status_code, 200)
        self.assertTrue(self.get(f"candidates/{c.pk}/employment").json()["salaryConfirmed"])
        r = self.put(f"candidates/{c.pk}/employment", {"salaryAmount": 32000})
        self.assertFalse(r.json()["salaryConfirmed"])  # a salary change clears the confirmation
        bad = {"basic": 1, "da": 1, "retainingAllowance": 1, "otherAllowance": 1, "petrolAllowance": 1, "hra": 1,
               "specialAllowance": 1, "ca": 1}  # fmt: skip
        self.assertEqual(self.put(f"candidates/{c.pk}/employment", {"salaryBreakup": bad}).json()["code"],
                         "salaryBreakup")  # fmt: skip
        r = self.put(f"candidates/{c.pk}/employment", {"reportingManagerId": self.desig.pk + 999})
        self.assertEqual(r.json()["code"], "reportingManagerId")
        prod_shift = ShiftTemplate.objects.create(name="P", shift_type="production", start_time=time(8),
                                                  end_time=time(20))  # fmt: skip
        self.assertEqual(
            self.put(f"candidates/{c.pk}/employment", {"shiftId": prod_shift.pk}).json()["code"], "shiftId"
        )
        r = self.put(f"candidates/{c.pk}/employment", {"employeeCode": "HOD1"})
        self.assertEqual((r.status_code, r.json()["code"]), (409, "code_taken"))

    def test_salary_figures_follow_the_engines_salary_rule(self):
        c = self.to_verified()
        self.put(f"candidates/{c.pk}/employment", {"salaryAmount": 30000})
        self.post(f"candidates/{c.pk}/confirm-salary")
        viewer = self.login({"recruitment": "view"})
        employment = self.get(f"candidates/{c.pk}", headers=viewer).json()["employment"]
        self.assertEqual((employment["salaryAmount"], employment["salaryBreakup"], employment["salaryHidden"]),
                         (None, None, True))  # fmt: skip
        self.assertIsNone(self.get(f"candidates/{c.pk}/employment", headers=viewer).json()["salaryAmount"])
        self.assertEqual(self.get(f"candidates/{c.pk}/employment").json()["salaryAmount"], 30000.0)
        self.assertFalse(any("30,000" in e["title"] for e in self.get(f"candidates/{c.pk}", headers=viewer).json()[
            "timeline"]))  # fmt: skip
        # Recruitment Edit without salary access: may configure (Edit on the employment step) but not issue salary letters
        editor = self.login({"recruitment": "edit"})
        self.assertEqual(self.get(f"candidates/{c.pk}/employment", headers=editor).json()["salaryAmount"], 30000.0)
        r = self.post(f"candidates/{c.pk}/letters", {"templateKeys": ["offer_letter"]}, headers=editor)
        self.assertEqual((r.status_code, r.json()["code"]), (403, "salary_hidden"))
        r = self.post(f"candidates/{c.pk}/letters", {"templateKeys": ["policy_handbook"]}, headers=editor)
        self.assertEqual(r.status_code, 200, r.content)
        salary_hr = self.login({"recruitment": "edit", "employees": "edit", "salary": "view"})
        r = self.post(f"candidates/{c.pk}/letters", {"templateKeys": ["offer_letter"]}, headers=salary_hr)
        self.assertEqual(r.status_code, 200, r.content)

    def test_letters_need_verification_and_acknowledgements_lead_to_ready_to_join(self):
        c = self.register()
        r = self.post(f"candidates/{c.pk}/letters", {"templateKeys": ["policy_handbook"]})
        self.assertEqual((r.status_code, r.json()["code"]), (409, "not_verified"))
        c = self.to_verified(email="v@example.test", phone="9000000003", proposedEmployeeCode="30091")
        self.put(f"candidates/{c.pk}/employment", {"salaryAmount": 25000})
        self.post(f"candidates/{c.pk}/confirm-salary")
        r = self.post(f"candidates/{c.pk}/letters", {})
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual(body["candidate"]["status"], "acknowledgement_pending")
        self.assertEqual({x["templateKey"] for x in body["letters"]}, {"offer_letter", "salary_structure",
                                                                        "appointment_letter", "policy_handbook",
                                                                        "confidentiality_agreement"})  # fmt: skip
        job = self.jobs(c, email_type="onboarding_letters").get()
        self.assertEqual(len(job.attachments["letterIds"]), 5)
        self.assertTrue(self.jobs(c, email_type="onboarding_ack_reminder", status="scheduled").exists())
        queue.tick()
        job.refresh_from_db()
        self.assertEqual(job.status, "sent")
        self.assertEqual(job.sent_log.attachments.count(), 5)
        c = self.reload(c)
        for letter in records.active_letters(c):
            if letter.requires_ack:
                ps.acknowledge(c, letter.pk, {"accepted": True, "name": "Arun Kumar"}, "1.2.3.4")
        c = self.reload(c)
        self.assertEqual(c.status, "ready_to_join")
        offer = IssuedLetter.objects.get(ref_type="onboarding_candidate", ref_id=c.pk, template__key="offer_letter")
        self.assertIn("Arun Kumar", offer.rendered_body)
        self.assertIn("25,000.00", offer.rendered_body)
        r = self.post(f"candidates/{c.pk}/letters/{offer.pk}/revoke", {"reason": "Wrong salary"})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["candidate"]["status"], "letters_issued")

    def test_joining_and_the_checklist(self):
        c = self.to_verified()
        checks = {v["key"]: v["ok"] for v in self.get(f"candidates/{c.pk}/validation").json()}
        self.assertEqual(len(checks), 10)
        self.assertTrue(checks["personal_verified"] and checks["documents_verified"] and checks["bank_verified"])
        self.assertTrue(checks["department_hod"] and checks["code_available"])
        self.assertFalse(checks["salary_confirmed"] or checks["shift_assigned"] or checks["joining_confirmed"])
        future = (ist_today() + timedelta(days=2)).isoformat()
        r = self.post(f"candidates/{c.pk}/confirm-joining", {"actualJoiningDate": future})
        self.assertEqual(r.json()["code"], "future_date")
        r = self.post(f"candidates/{c.pk}/confirm-joining", {"actualJoiningDate": ist_today().isoformat()})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["candidate"]["status"], "joined")
        self.assertTrue(IssuedLetter.objects.filter(ref_id=c.pk, template__key="joining_report").exists())
        self.assertFalse(self.jobs(c, stage="joining", status="scheduled").exists())


# ─────────────────────────── Insert into HRMS ───────────────────────────


class InsertIntoHrms(OnboardingBase):
    def test_insert_creates_the_staff_employee_and_everything_with_it(self):
        c = self.to_ready()
        self.assertTrue(self.jobs(c, email_type="onboarding_approval_hr").exists())
        before = Employee.objects.count()
        r = self.post(f"candidates/{c.pk}/insert")
        self.assertEqual(r.status_code, 201, r.content)
        body = r.json()
        self.assertFalse(body["alreadyInserted"])
        self.assertEqual(body["candidate"]["status"], "inserted")
        emp = Employee.objects.get(pk=body["employee"]["id"])
        self.assertEqual(Employee.objects.count(), before + 1)
        self.assertEqual((emp.employee_code, emp.first_name, emp.last_name), ("30085", "Arun", "Kumar"))
        self.assertEqual((emp.employment_type, emp.branch_id, emp.department_id, emp.designation_id),
                         ("staff", self.branch.pk, self.dept.pk, self.desig.pk))  # fmt: skip
        self.assertEqual(emp.join_date, ist_today().isoformat())
        self.assertEqual(emp.salary_amount, 30000)
        self.assertEqual(emp.salary_basic + emp.salary_da + emp.salary_retaining_allowance, 15000)
        self.assertEqual((emp.bank_account, emp.bank_ifsc, emp.bank_name), ("123456789012", "SBIN0001234", "SBI"))
        self.assertEqual((emp.uan_number, emp.gender, emp.blood_group), ("100200300400", "male", "O+"))
        self.assertEqual(emp.phone, "9876543210")
        self.assertEqual(emp.email, "arun.personal@example.test")
        self.assertTrue(emp.photo_url.startswith("data:image/"))
        self.assertIn("641601", emp.address)
        self.assertIn("Aadhaar 123456789012", emp.id_proof)
        self.assertEqual(emp.reporting_manager_id, self.hod.pk)
        self.assertIsNotNone(emp.unit_code)
        self.assertIsNotNone(emp.probation_end_date)
        cats = sorted(EmployeeDocument.objects.filter(employee=emp).values_list("category", flat=True))
        self.assertEqual(cats, sorted(["bank_passbook", "voter_id_or_birth_certificate", "staff_letter", "staff_letter",
                                       "staff_letter"]))  # fmt: skip
        assignment = EmployeeShiftAssignment.objects.get(employee=emp)
        self.assertEqual((assignment.shift_id, assignment.effective_from), (self.shift.pk, ist_today()))
        self.assertFalse(ManagerEmployeeAssignment.objects.filter(employee=emp).exists())  # the department's HOD
        self.assertEqual(sorted(c.tasks.values_list("key", flat=True)), ["biometric_enrolment", "id_card",
                                                                          "mobile_activation"])  # fmt: skip
        self.assertFalse(IssuedLetter.objects.filter(ref_id=c.pk, ref_type="onboarding_candidate",
                                                     employee__isnull=True).exists())  # fmt: skip
        self.assertTrue(IssuedLetter.objects.filter(ref_id=c.pk, template__key="welcome_letter").exists())
        welcome = self.jobs(c, email_type="onboarding_welcome").get()
        self.assertEqual(len(welcome.attachments["letterIds"]), 1)
        self.assertEqual(self.jobs(c, status="scheduled").exclude(pk=welcome.pk).count(), 0)
        self.assertFalse(PortalLink.objects.filter(ref_id=c.pk, revoked_at__isnull=True).exists())
        queue.tick()
        welcome.refresh_from_db()
        self.assertEqual(welcome.status, "sent")
        self.assertIn("30085", welcome.sent_log.message_text)
        # idempotent: a second click answers the same employee
        again = self.post(f"candidates/{c.pk}/insert")
        self.assertEqual(again.status_code, 200, again.content)
        self.assertTrue(again.json()["alreadyInserted"])
        self.assertEqual(again.json()["employee"]["id"], emp.pk)
        self.assertEqual(Employee.objects.count(), before + 1)
        # tasks and history
        task = c.tasks.get(key="id_card")
        r = self.post(f"candidates/{c.pk}/tasks/{task.pk}", {"status": "done", "notes": "Printed"})
        self.assertEqual((r.json()["status"], r.json()["doneBy"]), ("done", "onb_admin"))
        history = self.get("history", status="inserted").json()
        self.assertEqual(history["items"][0]["employeeCode"], "30085")
        self.assertEqual(history["counts"]["inserted"], 1)
        self.assertEqual(self.post(f"candidates/{c.pk}/cancel", {"reason": "x"}).json()["code"], "inserted")

    def test_a_failure_rolls_everything_back(self):
        c = self.to_ready()
        before = (Employee.objects.count(), EmployeeDocument.objects.count())
        with mock.patch("api.onboarding.insert._shift", side_effect=RuntimeError("shift table locked")):
            r = self.post(f"candidates/{c.pk}/insert")
        self.assertEqual((r.status_code, r.json()["code"]), (400, "insert_failed"))
        self.assertEqual((Employee.objects.count(), EmployeeDocument.objects.count()), before)
        self.assertFalse(Employee.objects.filter(employee_code="30085").exists())
        c = self.reload(c)
        self.assertEqual((c.status, c.employee_id), ("ready_for_approval", None))
        self.assertFalse(c.tasks.exists())
        self.assertEqual(self.post(f"candidates/{c.pk}/insert").status_code, 201)  # and it works once fixed

    def test_validation_blocks_and_a_taken_code_is_refused(self):
        c = self.to_verified()
        r = self.post(f"candidates/{c.pk}/insert")
        self.assertEqual((r.status_code, r.json()["code"]), (409, "validation_failed"))
        self.assertTrue(r.json()["checks"])
        c = self.to_ready(email="z@example.test", phone="9000000009", proposedEmployeeCode="30200")
        Employee.objects.create(employee_code="30200", first_name="Someone", last_name="Else", branch=self.branch)
        r = self.post(f"candidates/{c.pk}/insert")
        self.assertEqual((r.status_code, r.json()["code"]), (409, "validation_failed"))
        self.assertEqual([x["key"] for x in r.json()["checks"]], ["code_available"])

    def test_the_approval_right_and_an_explicit_hod(self):
        c = self.to_ready()
        self.put(f"candidates/{c.pk}/employment", {"reportingManagerId": self.other_hod.pk})
        self.assertEqual(self.reload(c).status, "ready_for_approval")
        no_right = self.login({"recruitment": "edit"}, approvals={"onboarding_insert": False})
        r = self.post(f"candidates/{c.pk}/insert", headers=no_right)
        self.assertEqual((r.status_code, r.json()["code"]), (403, "approval_not_permitted"))
        self.assertFalse(self.get(f"candidates/{c.pk}", headers=no_right).json()["allowedActions"]["insert"])
        viewer = self.login({"recruitment": "view"})
        self.assertEqual(self.post(f"candidates/{c.pk}/insert", headers=viewer).status_code, 403)
        with_right = self.login({"recruitment": "edit"}, approvals={"onboarding_insert": True})
        r = self.post(f"candidates/{c.pk}/insert", headers=with_right)
        self.assertEqual(r.status_code, 201, r.content)
        emp = Employee.objects.get(pk=r.json()["employee"]["id"])
        self.assertTrue(ManagerEmployeeAssignment.objects.filter(manager=self.other_dm, employee=emp).exists())
        self.assertEqual(emp.reporting_manager_id, self.other_hod.pk)


# ─────────────────────────── scope, permissions, settings ───────────────────────────


class ScopeAndPermissions(OnboardingBase):
    def test_department_heads_list_for_the_employment_form(self):
        # lead 2026-11-28: the reporting-manager choices without User Management access
        rows = self.get("department-heads").json()
        by_code = {r["employeeCode"]: r for r in rows}
        self.assertEqual(set(by_code), {"HOD1", "HOD2"})
        self.assertEqual(by_code["HOD1"]["departments"], [{"id": self.dept.pk, "name": self.dept.name}])
        self.assertEqual(by_code["HOD2"]["departments"], [])
        self.other_dm.is_active = False
        self.other_dm.save()
        self.assertEqual([r["employeeCode"] for r in self.get("department-heads").json()], ["HOD1"])

    def test_a_branch_login_works_on_its_own_unit_only(self):
        mine = self.register()
        other_dept = Department.objects.create(name="IT2", branch=self.other_branch)
        other_desig = Designation.objects.create(title="Clerk", department=other_dept)
        theirs = self.register(email="t@example.test", phone="9000000004", proposedEmployeeCode="40001",
                               branchId=self.other_branch.pk, departmentId=other_dept.pk,
                               designationId=other_desig.pk)  # fmt: skip
        branch_user = self.login({"recruitment": "edit", "recruitment.settings": "edit"}, branch=self.branch)
        self.assertEqual([i["id"] for i in self.get("candidates", headers=branch_user).json()["items"]], [mine.pk])
        self.assertEqual(self.get(f"candidates/{theirs.pk}", headers=branch_user).status_code, 404)
        self.assertEqual(self.post(f"candidates/{theirs.pk}/cancel", {"reason": "x"}, headers=branch_user).status_code,
                         404)  # fmt: skip
        r = self.post("candidates", self.body(email="u@example.test", phone="9000000005", proposedEmployeeCode="40002",
                                              branchId=self.other_branch.pk), headers=branch_user)  # fmt: skip
        self.assertEqual(r.json()["code"], "branchId")
        r = self.put("settings", {"submissionDays": 5}, headers=branch_user)
        self.assertEqual((r.status_code, r.json()["code"]), (403, "branch_scope"))
        # Compose (the engine) knows the candidate's unit too
        compose = {"to": "a@example.test", "subject": "Hi {{candidate_name}}", "body": "Hello", "module": "onboarding",
                   "refType": "onboarding_candidate"}  # fmt: skip
        r = self.client.post("/api/hr-automation/emails/compose", {**compose, "refId": theirs.pk},
                             content_type="application/json", **branch_user)  # fmt: skip
        self.assertEqual(r.status_code, 404)
        r = self.client.post("/api/hr-automation/emails/compose", {**compose, "refId": mine.pk},
                             content_type="application/json", **branch_user)  # fmt: skip
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(EmailMessageLog.objects.get(pk=r.json()["log"]["id"]).subject, "Hi Arun Kumar")

    def test_view_reads_hidden_sees_nothing_and_settings_have_their_own_key(self):
        c = self.register()
        viewer = self.login({"recruitment": "view"})
        self.assertEqual(self.get("candidates", headers=viewer).status_code, 200)
        self.assertEqual(self.get(f"candidates/{c.pk}", headers=viewer).status_code, 200)
        self.assertEqual(self.post("candidates", self.body(email="v@example.test"), headers=viewer).status_code, 403)
        self.assertEqual(self.patch(f"candidates/{c.pk}", {"notes": "x"}, headers=viewer).status_code, 403)
        hidden = self.login({"recruitment": "edit", "recruitment.onboarding": "hidden"})
        self.assertEqual(self.get("overview", headers=hidden).status_code, 403)
        self.assertEqual(self.get("candidates", headers=hidden).status_code, 403)
        no_verify = self.login({"recruitment": "edit", "recruitment.onboarding.verification": "view"})
        r = self.post(f"candidates/{c.pk}/request-document", {"label": "X"}, headers=no_verify)
        self.assertEqual(r.status_code, 403)
        editor = self.login({"recruitment": "edit", "recruitment.settings": "view"})
        self.assertEqual(self.put("settings", {"submissionDays": 5}, headers=editor).status_code, 403)
        self.assertFalse(self.get("settings", headers=editor).json()["canChange"])

    def test_settings_defaults_save_and_validate(self):
        body = self.get("settings").json()
        self.assertEqual((body["submissionDays"], body["firstReminderHours"], body["requireOtp"]), (3, 24, True))
        self.assertEqual(len(body["documentRequirements"]), 15)
        self.assertEqual(body["lettersAfterInsert"], ["welcome_letter"])
        self.assertEqual(body["approvalRight"]["kind"], "onboarding_insert")
        self.assertTrue(body["canChange"])
        docs = body["documentRequirements"] + [{"key": "police_verification", "label": "Police verification",
                                                "fresher": "optional", "experienced": "mandatory"}]  # fmt: skip
        r = self.put("settings", {"submissionDays": 5, "documentRequirements": docs, "languages": ["en"],
                                  "hrContactEmail": "hrdesk@example.test"})  # fmt: skip
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual((r.json()["submissionDays"], r.json()["languages"]), (5, ["en"]))
        c = self.register()
        self.assertTrue(c.documents.filter(doc_type="police_verification", requirement="optional").exists())
        self.assertEqual(self.put("settings", {"submissionDays": 0}).json()["code"], "submissionDays")
        self.assertEqual(self.put("settings", {"lettersAfterInsert": ["nope"]}).json()["code"], "lettersAfterInsert")
        self.assertEqual(self.put("settings", {"languages": ["ta"]}).json()["code"], "languages")
        bad = [{"key": "Bad Key", "label": "x", "fresher": "optional", "experienced": "optional"}]
        self.assertEqual(self.put("settings", {"documentRequirements": bad}).json()["code"], "documentRequirements")

    def test_the_paths_resolve_to_their_keys(self):
        from .permission_registry import resolve_module

        self.assertEqual(resolve_module("onboarding/candidates/3/insert"), "recruitment.onboarding.approval")
        self.assertEqual(resolve_module("onboarding/settings"), "recruitment.settings")
        self.assertIsNone(resolve_module("portal/onboarding/abc/state"))

    def test_document_rows_never_duplicate_the_current_one(self):
        c = self.register()
        with self.assertRaises(IntegrityError), transaction.atomic():
            OnboardingDocument.objects.create(candidate=c, doc_type="photo", label="Again")
