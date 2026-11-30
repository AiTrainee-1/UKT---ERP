"""Staff Offboarding: the public portals. The employee's exit portal (/api/portal/offboarding/<token>/...: the code gate,
state, handover, the confidential exit interview, contact verification by a code to the new email, a query to HR,
documents, a withdrawal request, still working after the separation), a department's clearance
(/api/portal/exit-clearance/<token>/...: both spellings, a decision stops the reminders) and an external settlement
reviewer (/api/portal/settlement-review/<token>/...). smtplib is patched (tests_offboarding.OffboardingBase)."""

from unittest import mock

from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone

from .models import (
    ActivityEntry,
    EmailMessageLog,
    Employee,
    ExitInterview,
    OffboardingSettings,
    PortalLink,
    ResignationRequest,
)
from .offboarding import automation
from .tests_offboarding import PDF, PREVIEW, OffboardingBase, figures


class PortalBase(OffboardingBase):
    def open_session(self, base, code=123456):
        with mock.patch("api.hr_automation.portal.secrets.randbelow", return_value=code):
            r = self.client.post(f"{base}/otp")
        self.assertEqual(r.status_code, 200, r.content)
        r = self.client.post(f"{base}/verify", {"code": f"{code:06d}"}, content_type="application/json")
        self.assertEqual(r.status_code, 200, r.content)
        return {"HTTP_X_PORTAL_SESSION": r.json()["session"]}


class ExitPortal(PortalBase):
    def setUp(self):
        super().setUp()
        self.r = self.accepted()
        self.token = automation.portal_url(self.r).rsplit("/", 1)[1]
        self.base = f"/api/portal/offboarding/{self.token}"
        self.session = {}

    def pget(self, suffix, **params):
        return self.client.get(f"{self.base}{suffix}", params, **self.session)

    def psend(self, method, suffix, body=None):
        return getattr(self.client, method)(
            f"{self.base}{suffix}", body or {}, content_type="application/json", **self.session
        )

    def test_the_code_gate_and_the_state(self):
        r = self.pget("/state")
        self.assertEqual((r.status_code, r.json()["code"]), (401, "session_required"))
        self.assertEqual(r["Cache-Control"], "no-store")
        link = self.client.get(self.base).json()
        self.assertEqual((link["purpose"], link["otpRequired"]), ("offboarding", True))
        self.session = self.open_session(self.base)
        body = self.pget("/state").json()
        self.assertEqual(body["employee"]["code"], "30085")
        self.assertEqual(body["resignation"]["refNo"], self.r.ref_no)
        self.assertTrue(body["resignation"]["lwdConfirmed"])
        self.assertEqual(body["clearance"]["total"], 7)
        self.assertFalse(body["settlement"]["visible"])
        self.assertTrue(body["handover"]["editable"])
        self.assertEqual(
            [d["title"] for d in body["documents"]], ["RESIGNATION ACKNOWLEDGEMENT", "RESIGNATION ACCEPTANCE LETTER"]
        )
        pdf = self.pget(f"/documents/{body['documents'][1]['id']}/pdf")
        self.assertEqual(pdf["Content-Type"], "application/pdf")

    def test_handover_interview_and_its_confidentiality(self):
        self.session = self.open_session(self.base)
        res = self.psend(
            "put",
            "/handover",
            {
                "summary": "Code in the repo",
                "items": [{"item": "Server passwords", "handedTo": "Suresh", "status": "handed_over"}],
            },
        )
        self.assertEqual(res.status_code, 200, res.content)
        self.assertTrue(res.json()["handover"]["submittedAt"])
        bad = self.psend("post", "/interview", {"ratings": {"overall": 9}, "primaryReason": "career_growth"})
        self.assertEqual(bad.json()["code"], "ratings")
        answers = {
            "ratings": {k: 4 for k in ("overall", "environment", "manager", "salary", "growth", "balance", "support")},
            "primaryReason": "higher_salary",
            "reasons": ["career_growth"],
            "suggestions": "A canteen please",
            "wouldRejoin": "yes",
        }
        res = self.psend("post", "/interview", answers)
        self.assertEqual(res.status_code, 200, res.content)
        self.assertTrue(res.json()["interview"]["submitted"])
        self.assertEqual(self.psend("post", "/interview", answers).json()["code"], "already_submitted")
        interview = ExitInterview.objects.get(resignation=self.r)
        self.assertEqual((interview.primary_reason, interview.would_rejoin), ("higher_salary", True))
        for e in ActivityEntry.objects.filter(module="offboarding", ref_id=self.r.pk):
            self.assertNotIn("canteen", (e.title + e.detail).lower())  # the timeline never shows the answers
        # the handover reminder is no longer needed
        reminder = self.jobs(self.r, email_type="offboarding_handover_reminder").get()
        self.assertFalse(automation.handle(reminder).send)

    def test_a_new_personal_email_is_verified_with_a_code(self):
        self.session = self.open_session(self.base)
        with mock.patch("api.offboarding.portal_service.secrets.randbelow", return_value=654321):
            res = self.psend(
                "put", "/contact", {"personalEmail": "arun.home@example.test", "personalPhone": "9876543210"}
            )
        self.assertEqual(res.status_code, 200, res.content)
        self.assertTrue(res.json()["contactResult"]["codeSent"])
        sent = EmailMessageLog.objects.filter(email_type="portal_otp").latest("id")  # the code to the new address
        self.assertNotIn("654321", sent.message_text)  # masked in the stored copy
        self.assertEqual(self.psend("put", "/contact", {"code": "111111"}).json()["code"], "otp_wrong")
        res = self.psend("put", "/contact", {"code": "654321"})
        self.assertTrue(res.json()["contact"]["verified"])
        self.r.refresh_from_db()
        self.assertEqual((self.r.personal_email, self.r.personal_phone), ("arun.home@example.test", "9876543210"))

    def test_a_query_reaches_hr_and_is_logged_on_the_resignation(self):
        self.session = self.open_session(self.base)
        res = self.psend("post", "/query", {"subject": "PF transfer", "message": "How do I move my PF?"})
        self.assertEqual(res.status_code, 200, res.content)
        log = EmailMessageLog.objects.filter(
            email_type="hr_manual_email", ref_type="resignation", ref_id=self.r.pk
        ).get()
        self.assertIn("hrteam@example.test", log.to_emails or log.recipient_email)
        self.assertEqual(res.json()["queries"][0]["subject"], "PF transfer")

    def test_the_portal_still_works_after_the_separation_and_shows_the_approved_settlement(self):
        self.lwd_passed(self.r)
        self.ready(self.r)
        self.post(f"requests/{self.r.pk}/separation", {"attendanceReviewed": True})
        self.assertEqual(Employee.objects.get(pk=self.emp.pk).status, "inactive")
        self.post(f"requests/{self.r.pk}/settlement/advance", {"decision": "submit"})
        self.post(f"requests/{self.r.pk}/settlement/advance", {"decision": "approve"})
        self.post(f"requests/{self.r.pk}/settlement/advance", {"decision": "approve"})
        link = PortalLink.objects.filter(purpose="offboarding", ref_id=self.r.pk, revoked_at__isnull=True).get()
        self.assertGreater((link.expires_at - timezone.now()).days, 80)  # Settings' exit portal validity
        self.session = self.open_session(self.base)
        body = self.pget("/state").json()
        self.assertTrue(body["resignation"]["separated"])
        self.assertTrue(body["settlement"]["visible"])
        self.assertIn("net", body["settlement"]["totals"])
        titles = {d["title"] for d in body["documents"]}
        self.assertIn("RELIEVING LETTER", titles)
        self.assertFalse(body["handover"]["editable"])

    def test_a_withdrawal_request_and_the_closed_portal(self):
        self.session = self.open_session(self.base)
        res = self.psend("post", "/withdrawal", {"reason": "My family wants me to stay"})
        self.assertEqual(res.json()["resignation"]["withdrawalRequested"], True)
        self.r.refresh_from_db()
        self.assertEqual(self.r.offboarding_stage, "withdrawal_requested")
        self.post(f"requests/{self.r.pk}/withdrawal", {"action": "approve", "reason": "Accepted"})
        self.assertEqual(self.pget("/state").status_code, 410)


class ClearancePortal(PortalBase):
    def setUp(self):
        super().setUp()
        self.r = self.accepted()
        self.task = self.r.clearance_tasks.get(dept_key="it")
        automation.issue_task_link(self.task, by="test", origin="https://hrms.example")
        self.task.refresh_from_db()
        self.token = automation.task_url(self.task).rsplit("/", 1)[1]

    def test_both_spellings_the_decision_and_the_reminders(self):
        self.assertTrue(automation.task_url(self.task).startswith("https://hrms.example/exit-clearance/"))
        base = f"/api/portal/exit-clearance/{self.token}"
        self.assertEqual(self.client.get(f"{base}/state").status_code, 401)
        self.assertEqual(self.client.get(base).json()["purpose"], "exit_clearance")
        session = self.open_session(base)
        state = self.client.get(f"{base}/state", **session).json()
        self.assertEqual((state["employee"]["code"], state["department"]["key"]), ("30085", "it"))
        self.assertEqual(state["tasks"][0]["instructions"], "Laptop, desktop, email and system access.")
        underscore = self.client.get(f"/api/portal/exit_clearance/{self.token}/state", **session)
        self.assertEqual(underscore.status_code, 200)
        issue = self.client.post(f"{base}/decide", {"status": "issue_found"}, **session)
        self.assertEqual(issue.json()["code"], "remarks")
        res = self.client.post(
            f"{base}/decide",
            {
                "status": "cleared",
                "remarks": "Laptop returned",
                "name": "Ravi (IT)",
                "file": SimpleUploadedFile("ok.pdf", PDF),
            },
            **session,
        )
        self.assertEqual(res.status_code, 200, res.content)
        self.task.refresh_from_db()
        self.assertEqual(
            (self.task.status, self.task.decided_by_name, self.task.decided_via), ("cleared", "Ravi (IT)", "portal")
        )
        self.assertTrue(self.task.file)
        self.assertFalse(self.jobs(self.r, params__taskId=self.task.pk, status="scheduled").exists())
        detail = self.get(f"requests/{self.r.pk}").json()
        it = next(t for t in detail["clearance"] if t["deptKey"] == "it")
        self.assertEqual(it["file"]["name"], "ok.pdf")
        self.assertEqual(self.get(f"requests/{self.r.pk}/clearance/{self.task.pk}/file").status_code, 200)


class SettlementReviewPortal(PortalBase):
    def test_an_external_accounts_reviewer_approves_on_the_link(self):
        OffboardingSettings.objects.filter(pk=1).update(
            settlement_chain=[
                {
                    "key": "accounts",
                    "label": "Accounts verifies",
                    "enabled": True,
                    "email": "accounts.head@example.test",
                },
                {"key": "auditor", "label": "Auditor reviews", "enabled": False, "email": ""},
                {"key": "management", "label": "Management approves", "enabled": True, "email": ""},
            ]
        )
        r = self.accepted()
        with mock.patch(PREVIEW, return_value=figures()):
            self.post(f"requests/{r.pk}/settlement/prepare")
        self.post(f"requests/{r.pk}/settlement/advance", {"decision": "submit"})
        link = PortalLink.objects.get(purpose="settlement_review", revoked_at__isnull=True)
        self.assertEqual(link.email, "accounts.head@example.test")
        job = self.jobs(r, email_type="offboarding_settlement_review").get()
        self.assertNotIn("review_link", job.params)  # the address is filled when the email goes, never stored
        values = automation.handle(job).params
        self.assertIn("/settlement-review/", values["review_link"])
        token = values["review_link"].rsplit("/", 1)[1]
        base = f"/api/portal/settlement-review/{token}"
        session = self.open_session(base)
        state = self.client.get(f"{base}/state", **session).json()
        self.assertEqual(state["step"]["key"], "accounts")
        self.assertTrue(state["settlement"]["totals"])
        res = self.client.post(
            f"{base}/decide", {"decision": "approve", "comment": "Checked"}, content_type="application/json", **session
        )
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.json()["settlement"]["status"], "accounts_verified")
        # management has no email: HR decides it, the reviewer's link is closed
        self.assertFalse(PortalLink.objects.filter(purpose="settlement_review", revoked_at__isnull=True).exists())
        self.assertFalse(res.json()["canDecide"])
        self.assertEqual(ResignationRequest.objects.get(pk=r.pk).offboarding_stage, "notice_period")
