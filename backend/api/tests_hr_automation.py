"""The shared HR Automation engine (Phase 1, 2026-11-28; api/hr_automation/, migration 0197).

send_email stays backward compatible; hand-written emails keep their HTML, Cc / Bcc and files and can be resent; the
queue is idempotent, retries, skips, honours its switch and sending hours and never sends a job twice; portal links and
one-time codes; letters (format, PDF, numbering, superseding, acknowledgement); letter template CRUD and versions; the
permission keys. smtplib is always mocked: no test talks to a mail server.
"""

import smtplib
from datetime import datetime, time, timedelta
from unittest import mock

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.utils import timezone

from . import email_service
from .clock import FACTORY_TZ
from .hr_automation import letters, mail, portal, queue, variables
from .hr_automation.errors import HrAutomationError
from .jwt_utils import sign_token
from .models import (
    ActivityEntry,
    AutomationJob,
    Branch,
    Department,
    Designation,
    EmailAttachment,
    EmailMessageLog,
    EmailMessageTemplate,
    EmailSettings,
    Employee,
    HrAutomationSettings,
    HRUser,
    IssuedLetter,
    LetterTemplate,
    PayrollSettings,
    PortalLink,
    PortalSession,
    RefCounter,
    Role,
)

SMTP = "api.email_service.smtplib.SMTP"
BASE = "/api/hr-automation"
PDF_BYTES = b"%PDF-1.4 a tiny test pdf\n%%EOF"


def configure_smtp():
    ps = PayrollSettings.get()
    for field, value in dict(
        smtp_host="smtp.gmail.com",
        smtp_port=587,
        smtp_username="hr@example.test",
        smtp_password="app-password-1234",
        smtp_from_email="hr@example.test",
        smtp_from_name="Acme HR",
        company_name="Acme Mills",
    ).items():
        setattr(ps, field, value)
    ps.save()
    return ps


def bearer(user: HRUser) -> dict:
    return {"HTTP_AUTHORIZATION": f"Bearer {sign_token({'role': 'hr', 'hrUserId': user.id, 'name': user.username})}"}


def sent(server):
    (msg,), kwargs = server.send_message.call_args
    return msg, kwargs


@override_settings(EMAIL_ALLOW_SENDING=True)
class Base(TestCase):
    def setUp(self):
        self.ps = configure_smtp()
        self.admin = HRUser.objects.create(username="hra_admin", password_hash="x", is_super_admin=True)
        self.hr = bearer(self.admin)
        self.branch = Branch.objects.create(name="Unit 1", code="Unit1")
        self.other_branch = Branch.objects.create(name="Unit 2", code="Unit2")
        self.dept = Department.objects.create(name="Weaving")
        self.desig = Designation.objects.create(title="Senior Weaver", department=self.dept)
        self.emp = Employee.objects.create(
            employee_code="HA1",
            first_name="Priya",
            last_name="Sharma",
            email="priya@example.test",
            status="active",
            branch=self.branch,
            department=self.dept,
            designation=self.desig,
            join_date="2026-12-01",
            salary_type="monthly",
            salary_amount=25000,
        )
        self.other_emp = Employee.objects.create(
            employee_code="HA2",
            first_name="Ravi",
            last_name="Nair",
            email="ravi@example.test",
            branch=self.other_branch,
        )

    def login(self, permissions, branch=None):
        role = Role.objects.create(name=f"HA role {Role.objects.count()}", permissions=permissions)
        user = HRUser.objects.create(
            username=f"ha_{HRUser.objects.count()}", password_hash="x", role=role, category="admin", branch=branch
        )
        return bearer(user)

    def post(self, path, body=None, headers=None):
        return self.client.post(f"{BASE}/{path}", body or {}, content_type="application/json", **(headers or self.hr))

    def put(self, path, body, headers=None):
        return self.client.put(f"{BASE}/{path}", body, content_type="application/json", **(headers or self.hr))

    def get(self, path, headers=None, **params):
        return self.client.get(f"{BASE}/{path}", params, **(headers or self.hr))

    def template(self, key="offer_letter", module="onboarding"):
        letters.ensure_defaults()
        return LetterTemplate.objects.get(module=module, key=key)

    def issue(self, key="offer_letter", **values):
        tpl = self.template(key)
        return letters.issue(
            tpl,
            module="onboarding",
            ref_type="employee",
            ref_id=self.emp.pk,
            values={**variables.context("onboarding", "employee", self.emp.pk), **values},
            employee=self.emp,
            issued_by="Tester",
        )


# ─────────────────────────── send_email stays compatible ───────────────────────────


class SendEmailCompatibility(Base):
    def test_an_existing_call_behaves_as_before_and_stores_the_new_columns(self):
        with mock.patch(SMTP) as smtp:
            log = email_service.send_email(
                "test_email",
                to_email="asha@example.test",
                params={},
                ps=self.ps,
                attachments=[("a.pdf", PDF_BYTES, "application/pdf")],
            )
        self.assertEqual(log.status, "sent")
        self.assertEqual(log.recipient_email, "asha@example.test")
        self.assertEqual(log.to_emails, "asha@example.test")
        self.assertEqual((log.cc_emails, log.bcc_emails, log.ref_type), ("", "", ""))
        self.assertIn("ACME MILLS", log.message_html)
        self.assertFalse(log.is_manual or log.automatic)
        self.assertEqual(log.attachment_name, "a.pdf")
        self.assertFalse(EmailAttachment.objects.exists())  # other modules keep only the names
        msg, kwargs = sent(smtp.return_value.__enter__.return_value)
        self.assertEqual(msg["To"], "asha@example.test")

    def test_an_automatic_refusal_still_leaves_no_row(self):
        EmailSettings.objects.update_or_create(pk=1, defaults={"emails_enabled": False})
        log = email_service.send_email("test_email", to_email="a@example.test", params={}, ps=self.ps, automatic=True)
        self.assertIsNone(log)
        self.assertFalse(EmailMessageLog.objects.exists())

    def test_body_override_keep_attachments_cc_bcc_and_ref(self):
        with mock.patch(SMTP) as smtp:
            log = email_service.send_email(
                "test_email",
                to_email="a@example.test",
                extra_to=["b@example.test"],
                cc=["c@example.test"],
                bcc=["d@example.test"],
                params={"company_name": "x"},
                ps=self.ps,
                body="Hello **there**",
                keep_attachments=True,
                attachments=[("note.txt", b"hello", "text/plain")],
                ref_type="employee",
                ref_id=self.emp.pk,
            )
        self.assertEqual(log.message_text, "Hello there")
        self.assertIn("<strong>there</strong>", log.message_html)
        self.assertEqual(log.to_emails, "a@example.test, b@example.test")
        self.assertEqual(
            (log.cc_emails, log.bcc_emails, log.ref_type), ("c@example.test", "d@example.test", "employee")
        )
        kept = log.attachments.get()
        self.assertEqual((kept.filename, kept.size, kept.file.read()), ("note.txt", 5, b"hello"))
        msg, kwargs = sent(smtp.return_value.__enter__.return_value)
        self.assertNotIn("d@example.test", str(msg))  # Bcc never in the headers
        self.assertIn("d@example.test", kwargs["to_addrs"])

    @override_settings(EMAIL_ALLOW_SENDING=False)
    def test_a_refused_manual_email_keeps_what_hr_wrote(self):
        log = email_service.send_email(
            "hr_manual_email",
            to_email="a@example.test",
            params={"heading": "Acme"},
            ps=self.ps,
            subject="Joining",
            body="Please come on Monday.",
            manual=True,
            keep_attachments=True,
            attachments=[("a.pdf", PDF_BYTES, "application/pdf")],
        )
        self.assertEqual(log.status, "blocked")
        self.assertEqual((log.subject, log.message_text), ("Joining", "Please come on Monday."))
        self.assertIn("Please come on Monday.", log.message_html)
        self.assertEqual(log.attachments.get().file.read(), PDF_BYTES)

    def test_the_catalog_has_the_new_modules_and_types(self):
        from . import email_catalog as catalog

        self.assertEqual(catalog.MODULES["onboarding"], "Staff Onboarding")
        self.assertEqual(catalog.MODULE_SWITCHES["offboarding"], "offboarding_emails_enabled")
        self.assertEqual(catalog.get("hr_manual_email").module, "other")
        subject, text, _h = email_service.render_email("portal_otp", {"code": "123456", "minutes": "10"})
        self.assertIn("Your verification code is 123456. It expires in 10 minutes.", text)
        # a module switch off blocks its emails (none of the new modules has a type yet: the switch is read by name)
        self.assertIn("onboarding", catalog.MODULES)


# ─────────────────────────── compose / preview / resend ───────────────────────────


class Compose(Base):
    def compose(self, headers=None, **fields):
        body = {
            "to": "priya@example.test",
            "cc": "boss@example.test",
            "bcc": "audit@example.test",
            "subject": "Welcome {{employee_name}}",
            "body": "Dear {{employee_name}},\n\nYour code is **{{employee_code}}**.",
            "module": "recruitment",
            "refType": "employee",
            "refId": str(self.emp.pk),
            "employeeId": str(self.emp.pk),
        }
        body.update(fields)
        return self.client.post(f"{BASE}/emails/compose", body, **(headers or self.hr))

    def test_a_compose_with_an_upload_and_a_letter_logs_html_cc_bcc_and_the_files(self):
        letter = self.issue()
        upload = SimpleUploadedFile("brief.pdf", PDF_BYTES, content_type="application/x-anything")
        with mock.patch(SMTP) as smtp:
            r = self.compose(files=[upload], letterIds=str(letter.pk))
        self.assertEqual(r.status_code, 201, r.content)
        row = r.json()["log"]
        self.assertEqual(row["to"], ["priya@example.test"])
        self.assertEqual((row["cc"], row["bcc"]), (["boss@example.test"], ["audit@example.test"]))
        self.assertEqual(row["subject"], "Welcome Priya Sharma")
        self.assertTrue(row["isManual"])
        self.assertFalse(row["automatic"])
        self.assertEqual(row["attachmentCount"], 2)
        log = EmailMessageLog.objects.get(pk=row["id"])
        self.assertEqual(log.email_type, "hr_manual_email")
        self.assertIn("<strong>HA1</strong>", log.message_html)
        self.assertEqual((log.related_module, log.ref_type, log.ref_id), ("recruitment", "employee", self.emp.pk))
        files = {a.filename: a for a in log.attachments.all()}
        self.assertEqual(files["brief.pdf"].file.read(), PDF_BYTES)
        self.assertEqual(files["brief.pdf"].content_type, "application/pdf")  # never the browser's claim
        letter_file = next(a for a in files.values() if a.filename != "brief.pdf")
        self.assertTrue(letter_file.file.read().startswith(b"%PDF"))
        msg, kwargs = sent(smtp.return_value.__enter__.return_value)
        self.assertEqual(msg["Cc"], "boss@example.test")
        self.assertIn("audit@example.test", kwargs["to_addrs"])
        letter.refresh_from_db()
        self.assertEqual(letter.sent_log_id, log.pk)
        entry = ActivityEntry.objects.get(event="email_sent")
        self.assertEqual((entry.ref_type, entry.ref_id, entry.actor_type), ("employee", self.emp.pk, "hr"))
        # the detail and the download
        detail = self.get(f"emails/{log.pk}").json()
        self.assertIn("Priya Sharma", detail["text"])
        self.assertEqual(len(detail["attachments"]), 2)
        a = detail["attachments"][0]
        download = self.get(f"emails/{log.pk}/attachments/{a['id']}")
        self.assertEqual(download.status_code, 200)
        self.assertIn("attachment", download["Content-Disposition"])

    def test_json_compose_without_files_and_the_default_cc(self):
        HrAutomationSettings.objects.update_or_create(pk=1, defaults={"default_cc": "hrcopy@example.test"})
        with mock.patch(SMTP):
            r = self.post(
                "emails/compose",
                {"to": ["a@example.test", "b@example.test"], "subject": "Hi", "body": "Hello", "module": "onboarding"},
            )
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(r.json()["log"]["to"], ["a@example.test", "b@example.test"])
        self.assertEqual(r.json()["log"]["cc"], ["hrcopy@example.test"])

    def test_requests_that_cannot_be_sent_as_written_are_refused(self):
        self.assertEqual(self.compose(to="").json()["code"], "no_recipient")
        self.assertEqual(self.compose(to="not-an-address").json()["code"], "invalid_email")
        self.assertEqual(self.compose(subject="").json()["code"], "no_subject")
        bad = SimpleUploadedFile("run.exe", b"MZ", content_type="application/octet-stream")
        self.assertEqual(self.compose(files=[bad]).json()["code"], "file")
        many = [SimpleUploadedFile(f"f{i}.txt", b"x") for i in range(11)]
        self.assertEqual(self.compose(files=many).json()["code"], "file")
        self.assertEqual(self.compose(letterIds="99999").json()["code"], "letter")
        self.assertFalse(EmailMessageLog.objects.exists())

    @override_settings(EMAIL_ALLOW_SENDING=False)
    def test_a_blocked_send_answers_its_reason_and_keeps_the_row(self):
        r = self.compose(files=[SimpleUploadedFile("a.txt", b"keep me")])
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.json()["code"], "email_blocked")
        self.assertIn("EMAIL_ALLOW_SENDING", r.json()["error"])
        log = EmailMessageLog.objects.get(pk=r.json()["log"]["id"])
        self.assertEqual(log.status, "blocked")
        self.assertEqual(log.attachments.get().file.read(), b"keep me")
        self.assertEqual(ActivityEntry.objects.get().event, "email_blocked")

    def test_a_mail_server_failure_is_a_502_with_the_row(self):
        with mock.patch(SMTP) as smtp:
            smtp.return_value.__enter__.return_value.send_message.side_effect = smtplib.SMTPException("boom")
            r = self.compose()
        self.assertEqual(r.status_code, 502)
        self.assertEqual(r.json()["code"], "email_failed")
        self.assertEqual(r.json()["log"]["status"], "failed")

    def test_a_record_that_is_an_employee_links_the_email_to_them(self):
        with mock.patch(SMTP):
            r = self.compose(employeeId="")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(EmailMessageLog.objects.get(pk=r.json()["log"]["id"]).employee_id, self.emp.pk)

    def test_preview_fills_variables_and_names_unknown_ones(self):
        r = self.post(
            "emails/preview",
            {
                "module": "recruitment",
                "refType": "employee",
                "refId": self.emp.pk,
                "subject": "Hi {{first_name}}",
                "body": "Dear {{employee_name}} of {{department}}, {{nope}}",
            },
        )
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual(body["subject"], "Hi Priya")
        self.assertIn("Dear Priya Sharma of Weaving,", body["text"])
        self.assertEqual(body["variablesUsed"], ["first_name", "employee_name", "department"])
        self.assertEqual(body["unknownVariables"], ["nope"])
        self.assertIn("ACME MILLS", body["html"])
        self.assertFalse(EmailMessageLog.objects.exists())

    def test_a_preview_without_a_record_uses_samples(self):
        body = self.post("emails/preview", {"module": "onboarding", "subject": "x", "body": "{{employee_name}}"}).json()
        self.assertEqual(body["text"], "Priya Sharma")
        self.assertEqual(body["unknownVariables"], [])


class Resend(Base):
    def first(self, **kwargs):
        with mock.patch(SMTP):
            return mail.compose_send(
                request=None,
                to=["priya@example.test"],
                cc=["boss@example.test"],
                subject="Docs",
                body="Here they are.",
                module="onboarding",
                ref_type="employee",
                ref_id=self.emp.pk,
                employee=self.emp,
                uploads=[("a.txt", b"one"), ("b.pdf", PDF_BYTES)],
                **kwargs,
            )

    def test_resend_makes_a_linked_row_with_the_same_files(self):
        original = self.first()
        with mock.patch(SMTP) as smtp:
            r = self.post(f"emails/{original.pk}/resend", {})
        self.assertEqual(r.status_code, 201, r.content)
        new = EmailMessageLog.objects.get(pk=r.json()["log"]["id"])
        self.assertEqual(new.resend_of_id, original.pk)
        self.assertEqual((new.subject, new.message_html), (original.subject, original.message_html))
        self.assertEqual(new.cc_emails, "boss@example.test")
        self.assertEqual(
            sorted((a.filename, a.file.read()) for a in new.attachments.all()),
            [("a.txt", b"one"), ("b.pdf", PDF_BYTES)],
        )
        msg, _kw = sent(smtp.return_value.__enter__.return_value)
        self.assertEqual(len(list(msg.iter_attachments())), 2)
        detail = self.get(f"emails/{original.pk}").json()
        self.assertEqual([x["id"] for x in detail["resends"]], [new.pk])
        self.assertEqual(r.json()["log"]["resendOf"], original.pk)

    def test_resend_to_other_addresses(self):
        original = self.first()
        with mock.patch(SMTP):
            r = self.post(f"emails/{original.pk}/resend", {"to": "new@example.test", "cc": ""})
        self.assertEqual(r.json()["log"]["to"], ["new@example.test"])
        self.assertEqual(r.json()["log"]["cc"], [])

    def test_an_old_row_without_html_is_rebuilt_from_its_text(self):
        old = EmailMessageLog.objects.create(
            recipient_email="old@example.test",
            email_type="hr_manual_email",
            related_module="recruitment",
            ref_type="employee",
            ref_id=self.emp.pk,
            subject="Old one",
            message_text="First line\n\nSecond para",
            status="sent",
        )
        with mock.patch(SMTP) as smtp:
            r = self.post(f"emails/{old.pk}/resend")
        self.assertEqual(r.status_code, 201, r.content)
        msg, _kw = sent(smtp.return_value.__enter__.return_value)
        html = msg.get_body(("html",)).get_content()
        self.assertIn("Second para", html)
        self.assertIn("ACME MILLS", html)

    def test_a_row_whose_files_were_not_kept_cannot_be_resent_as_it_was(self):
        old = EmailMessageLog.objects.create(
            recipient_email="old@example.test",
            email_type="interview_invite",
            subject="Invite",
            message_text="x",
            attachment_name="a.pdf",
            status="sent",
        )
        r = self.post(f"emails/{old.pk}/resend")
        self.assertEqual((r.status_code, r.json()["code"]), (409, "attachments_not_kept"))


class EmailLog(Base):
    def row(self, **kw):
        defaults = {"recipient_email": "x@example.test", "email_type": "hr_manual_email", "status": "sent"}
        return EmailMessageLog.objects.create(**{**defaults, **kw})

    def test_the_log_lists_only_automation_mail_with_filters_and_a_summary(self):
        self.row(related_module="onboarding", ref_type="employee", ref_id=self.emp.pk, is_manual=True, subject="A")
        self.row(related_module="onboarding", status="failed", subject="B")
        self.row(related_module="recruitment", email_type="interview_invite", subject="C")
        self.row(email_type="screening_rejection", subject="D")  # a recruitment type from before the engine
        self.row(email_type="salary_slip", subject="Slip")  # Gmail Control's, never here
        body = self.get("emails", module="all").json()
        self.assertEqual(body["total"], 4)
        self.assertEqual(body["summary"], {"sent": 3, "failed": 1, "blocked": 0, "total": 4})
        self.assertNotIn("Slip", [i["subject"] for i in body["items"]])
        self.assertEqual({i["subject"] for i in self.get("emails", module="onboarding").json()["items"]}, {"A", "B"})
        self.assertEqual({i["subject"] for i in self.get("emails", module="recruitment").json()["items"]}, {"C", "D"})
        self.assertEqual([i["subject"] for i in self.get("emails", manual="1").json()["items"]], ["A"])
        filtered = self.get("emails", module="onboarding", status="failed").json()
        self.assertEqual(([i["subject"] for i in filtered["items"]], filtered["summary"]["total"]), (["B"], 2))
        by_ref = self.get("emails", refType="employee", refId=self.emp.pk).json()
        self.assertEqual([i["subject"] for i in by_ref["items"]], ["A"])
        self.assertEqual(self.get("emails", q="slip").json()["total"], 0)
        self.assertEqual(self.get("emails", pageSize=2, page=2).json()["items"].__len__(), 2)
        salary = EmailMessageLog.objects.get(subject="Slip")
        self.assertEqual(self.get(f"emails/{salary.pk}").status_code, 404)

    def test_stats(self):
        self.row(related_module="onboarding")
        self.row(related_module="onboarding", status="blocked")
        queue.schedule(
            "onboarding", "employee", self.emp.pk, "s1", "e1", "test_email", "a@example.test",
            due_at=timezone.now() + timedelta(days=1), params={},
        )  # fmt: skip
        body = self.get("stats", module="onboarding").json()
        self.assertEqual((body["sent"], body["blocked"], body["scheduled"]), (1, 1, 1))
        self.assertEqual(len(body["last7Days"]), 7)
        self.assertEqual(body["last7Days"][-1]["sent"], 1)
        self.assertEqual(body["provider"], "Google Workspace SMTP")
        self.assertTrue(body["sendingAllowed"])
        EmailSettings.objects.update_or_create(pk=1, defaults={"onboarding_emails_enabled": False})
        body = self.get("stats", module="onboarding").json()
        self.assertFalse(body["sendingAllowed"])
        self.assertIn("Staff Onboarding", body["blockReason"])


# ─────────────────────────── the queue ───────────────────────────


class Queue(Base):
    def job(self, key="onboarding:1:reminder_1", stage="documents", due=None, email_type="test_email", **kw):
        return queue.schedule(
            kw.pop("module", "onboarding"),
            "employee",
            self.emp.pk,
            stage,
            key,
            email_type,
            kw.pop("to", "priya@example.test"),
            due_at=due or timezone.now() - timedelta(minutes=1),
            params=kw.pop("params", {}),
            **kw,
        )

    def tearDown(self):
        queue._HANDLERS.clear()

    def test_scheduling_the_same_event_twice_never_duplicates(self):
        a = self.job()
        b = self.job(to="someone@example.test")
        self.assertEqual(a.pk, b.pk)
        self.assertEqual(AutomationJob.objects.count(), 1)
        self.assertEqual(b.to_emails, "priya@example.test")

    def test_tick_sends_due_jobs_only(self):
        due = self.job()
        later = self.job("onboarding:1:reminder_2", due=timezone.now() + timedelta(hours=2))
        with mock.patch(SMTP) as smtp:
            summary = queue.tick()
        self.assertEqual((summary["claimed"], summary["sent"]), (1, 1))
        self.assertEqual(smtp.return_value.__enter__.return_value.send_message.call_count, 1)
        due.refresh_from_db()
        later.refresh_from_db()
        self.assertEqual((due.status, due.attempts, later.status), ("sent", 1, "scheduled"))
        log = due.sent_log
        self.assertTrue(log.automatic)
        self.assertEqual((log.job_id, log.employee_id, log.ref_type), (due.pk, self.emp.pk, "employee"))
        self.assertTrue(ActivityEntry.objects.filter(event="email_sent", ref_id=self.emp.pk).exists())

    def test_a_handler_can_skip_or_add_params(self):
        self.job("onboarding:1:a", email_type="hr_manual_email", params={"subject": "S", "message": "M"})
        self.job("onboarding:1:b")

        def handler(job):
            if job.event_key.endswith(":b"):
                return queue.Decision(send=False, reason="Already done")
            return queue.Decision(params={"message": "Changed by the handler"})

        queue.register_handler("onboarding", handler)
        with mock.patch(SMTP):
            summary = queue.tick()
        self.assertEqual((summary["sent"], summary["skipped"]), (1, 1))
        skipped = AutomationJob.objects.get(event_key="onboarding:1:b")
        self.assertEqual((skipped.status, skipped.last_error), ("skipped", "Already done"))
        sent_job = AutomationJob.objects.get(event_key="onboarding:1:a")
        self.assertEqual(sent_job.sent_log.message_text, "Changed by the handler")

    def test_a_failure_is_retried_then_failed(self):
        job = self.job()
        t0 = timezone.now()
        with mock.patch(SMTP) as smtp:
            smtp.return_value.__enter__.return_value.send_message.side_effect = smtplib.SMTPException("down")
            self.assertEqual(queue.tick(t0)["retry"], 1)
            job.refresh_from_db()
            self.assertEqual((job.status, job.attempts), ("scheduled", 1))
            self.assertEqual(round((job.due_at - t0).total_seconds() / 60), 15)
            self.assertEqual(queue.tick(t0 + timedelta(minutes=5))["claimed"], 0)  # not due yet
            queue.tick(t0 + timedelta(minutes=16))
            summary = queue.tick(t0 + timedelta(minutes=32))
        job.refresh_from_db()
        self.assertEqual(summary["failed"], 1)
        self.assertEqual((job.status, job.attempts), ("failed", 3))
        self.assertIn("down", job.last_error)
        self.assertIsNone(job.sent_log_id)
        self.assertEqual(job.email_logs.count(), 3)
        self.assertTrue(ActivityEntry.objects.filter(event="email_failed").exists())
        # HR's retry queues it again, from zero
        job = queue.retry(job)
        self.assertEqual((job.status, job.attempts), ("scheduled", 0))

    def test_cancel_by_stage(self):
        self.job("e:1", stage="documents")
        self.job("e:2", stage="documents")
        self.job("e:3", stage="joining")
        self.assertEqual(queue.cancel("onboarding", "employee", self.emp.pk, "documents", "Documents received"), 2)
        statuses = dict(AutomationJob.objects.values_list("event_key", "status"))
        self.assertEqual(statuses, {"e:1": "cancelled", "e:2": "cancelled", "e:3": "scheduled"})
        self.assertEqual(AutomationJob.objects.get(event_key="e:1").cancelled_reason, "Documents received")

    def test_sending_hours_and_the_queue_switch(self):
        HrAutomationSettings.objects.update_or_create(
            pk=1, defaults={"sending_hours_start": time(9, 0), "sending_hours_end": time(18, 0)}
        )
        job = self.job(due=datetime(2026, 11, 28, 7, 0, tzinfo=FACTORY_TZ))
        with mock.patch(SMTP):
            self.assertTrue(queue.tick(datetime(2026, 11, 28, 20, 0, tzinfo=FACTORY_TZ))["outsideHours"])
            job.refresh_from_db()
            self.assertEqual(job.status, "scheduled")
            HrAutomationSettings.objects.filter(pk=1).update(queue_enabled=False)
            self.assertTrue(queue.tick(datetime(2026, 11, 28, 10, 0, tzinfo=FACTORY_TZ))["disabled"])
            HrAutomationSettings.objects.filter(pk=1).update(queue_enabled=True)
            self.assertEqual(queue.tick(datetime(2026, 11, 28, 10, 0, tzinfo=FACTORY_TZ))["sent"], 1)
        # an overnight window
        row = HrAutomationSettings.get()
        row.sending_hours_start, row.sending_hours_end = time(22, 0), time(6, 0)
        self.assertTrue(queue.within_sending_hours(datetime(2026, 11, 28, 23, 0, tzinfo=FACTORY_TZ), row))
        self.assertFalse(queue.within_sending_hours(datetime(2026, 11, 28, 12, 0, tzinfo=FACTORY_TZ), row))

    def test_a_concurrent_tick_never_sends_the_same_job_twice(self):
        job = self.job()
        nested = []

        def deliver_and_tick_again(*args, **kwargs):
            nested.append(queue.tick())  # a second tick while the first is sending

        with mock.patch(SMTP) as smtp:
            server = smtp.return_value.__enter__.return_value
            server.send_message.side_effect = deliver_and_tick_again
            queue.tick()
        self.assertEqual(server.send_message.call_count, 1)
        self.assertEqual(nested[0]["claimed"], 0)
        job.refresh_from_db()
        self.assertEqual(job.status, "sent")
        self.assertEqual(EmailMessageLog.objects.filter(job=job).count(), 1)

    def test_a_switched_off_email_is_skipped_and_a_dev_machine_is_retried(self):
        EmailMessageTemplate.objects.create(email_type="test_email", is_enabled=False)
        job = self.job()
        queue.tick()
        job.refresh_from_db()
        self.assertEqual(job.status, "skipped")
        EmailMessageTemplate.objects.all().delete()
        other = self.job("e:dev")
        with override_settings(EMAIL_ALLOW_SENDING=False):
            queue.tick()
        other.refresh_from_db()
        self.assertEqual((other.status, other.attempts), ("scheduled", 1))
        self.assertIn("EMAIL_ALLOW_SENDING", other.last_error)

    def test_send_now_ignores_the_hours_and_refuses_a_sent_job(self):
        HrAutomationSettings.objects.update_or_create(
            pk=1, defaults={"queue_enabled": False, "sending_hours_start": time(9), "sending_hours_end": time(9, 1)}
        )
        job = self.job(due=timezone.now() + timedelta(days=3))
        with mock.patch(SMTP):
            r = self.post(f"queue/{job.pk}/send-now")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["status"], "sent")
        self.assertEqual(self.post(f"queue/{job.pk}/send-now").json()["code"], "not_pending")
        self.assertEqual(self.post(f"queue/{job.pk}/cancel").status_code, 409)

    def test_a_job_cut_off_while_sending_is_failed_not_sent_again(self):
        job = self.job()
        AutomationJob.objects.filter(pk=job.pk).update(status="sending")
        AutomationJob.objects.filter(pk=job.pk).update(updated_at=timezone.now() - timedelta(minutes=20))
        with mock.patch(SMTP) as smtp:
            queue.tick()
        smtp.assert_not_called()
        job.refresh_from_db()
        self.assertEqual(job.status, "failed")
        self.assertIn("Interrupted", job.last_error)

    def test_the_queue_endpoints(self):
        job = self.job(due=timezone.now() + timedelta(days=1))
        body = self.get("queue", module="onboarding").json()
        self.assertEqual(body["total"], 1)
        item = body["items"][0]
        self.assertEqual((item["eventKey"], item["emailTypeLabel"], item["to"]), (job.event_key, "Test Email", [
            "priya@example.test"
        ]))  # fmt: skip
        r = self.post(f"queue/{job.pk}/cancel", {"reason": "Not needed"})
        self.assertEqual((r.json()["status"], r.json()["cancelledReason"]), ("cancelled", "Not needed"))
        self.assertEqual(self.post(f"queue/{job.pk}/retry").json()["code"], "not_failed")


# ─────────────────────────── the portal ───────────────────────────


class Portal(Base):
    def setUp(self):
        super().setUp()
        self.link, self.token = portal.issue_link(
            "onboarding", "employee", self.emp.pk, "priya@example.test", created_by="Tester"
        )

    def url(self, suffix="", token=None, purpose="onboarding"):
        return f"/api/portal/{purpose}/{token or self.token}{suffix}"

    def send_code(self, code=123456):
        with mock.patch(SMTP), mock.patch("api.hr_automation.portal.secrets.randbelow", return_value=code):
            return self.client.post(self.url("/otp"))

    def verify(self, code="123456"):
        return self.client.post(self.url("/verify"), {"code": code}, content_type="application/json")

    def test_issue_open_revoke_and_expire(self):
        r = self.client.get(self.url())
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual((body["purpose"], body["email"], body["otpRequired"], body["verified"]), (
            "onboarding", "p***a@example.test", True, False
        ))  # fmt: skip
        self.assertEqual(body["company"]["name"], "Acme Mills")
        self.assertEqual(r["Cache-Control"], "no-store")
        self.link.refresh_from_db()
        self.assertEqual(self.link.open_count, 1)
        self.assertNotEqual(self.link.token_hash, self.token)
        _new, new_token = portal.issue_link("onboarding", "employee", self.emp.pk, "priya@example.test", created_by="")
        self.assertEqual(self.client.get(self.url()).json()["code"], "link_revoked")
        self.assertEqual(self.client.get(self.url(token=new_token)).status_code, 200)
        self.assertEqual(self.client.get(self.url(token=new_token, purpose="offboarding")).status_code, 404)
        self.assertEqual(self.client.get(self.url(token="x" * 40)).json()["code"], "link_invalid")
        PortalLink.objects.filter(token_hash=portal._hash(new_token)).update(expires_at=timezone.now())
        r = self.client.get(self.url(token=new_token))
        self.assertEqual((r.status_code, r.json()["code"]), (410, "link_expired"))

    def test_otp_send_wait_wrong_and_locked(self):
        r = self.send_code()
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json(), {"sent": True, "resendInSeconds": 60, "expiresInMinutes": 10})
        log = EmailMessageLog.objects.get(email_type="portal_otp")
        self.assertEqual((log.status, log.recipient_email, log.ref_type), ("sent", "priya@example.test", "portal_link"))
        self.assertNotIn("123456", log.message_text + log.message_html)  # masked in the history
        wait = self.send_code()
        self.assertEqual((wait.status_code, wait.json()["code"]), (429, "otp_wait"))
        wrong = self.verify("000000")
        self.assertEqual((wrong.status_code, wrong.json()["code"], wrong.json()["attemptsLeft"]), (400, "otp_wrong", 4))
        for _ in range(3):
            self.verify("000000")
        locked = self.verify("000000")
        self.assertEqual((locked.status_code, locked.json()["code"]), (423, "otp_locked"))
        self.assertEqual(self.verify("123456").status_code, 423)  # only a new code helps
        PortalLink.objects.filter(pk=self.link.pk).update(otp_sent_at=timezone.now() - timedelta(minutes=2))
        self.send_code(654321)
        self.assertEqual(self.verify("654321").status_code, 200)

    def test_an_expired_code_and_no_code(self):
        self.assertEqual(self.verify().json()["code"], "otp_required")
        self.send_code()
        PortalLink.objects.filter(pk=self.link.pk).update(otp_expires_at=timezone.now() - timedelta(seconds=1))
        self.assertEqual(self.verify().json()["code"], "otp_expired")

    def test_a_session_is_required_expires_and_logs_out(self):
        self.send_code()
        r = self.verify()
        self.assertEqual(r.status_code, 200, r.content)
        raw = r.json()["session"]
        self.assertEqual(self.verify().json()["code"], "otp_required")  # single use
        headers = {"HTTP_X_PORTAL_SESSION": raw}
        self.assertTrue(self.client.get(self.url(), **headers).json()["verified"])
        link = PortalLink.objects.get(pk=self.link.pk)
        request = mock.Mock(headers={})
        with self.assertRaises(HrAutomationError) as missing:
            portal.session_for(request, link)
        self.assertEqual((missing.exception.code, missing.exception.status), ("session_required", 401))
        request.headers = {"X-Portal-Session": raw}
        self.assertEqual(portal.session_for(request, link).link_id, link.pk)
        PortalSession.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
        with self.assertRaises(HrAutomationError) as expired:
            portal.session_for(request, link)
        self.assertEqual(expired.exception.code, "session_expired")
        PortalSession.objects.update(expires_at=timezone.now() + timedelta(hours=1))
        out = self.client.post(self.url("/logout"), **headers)
        self.assertEqual(out.json(), {"loggedOut": True})
        self.assertFalse(self.client.get(self.url(), **headers).json()["verified"])
        self.assertTrue(ActivityEntry.objects.filter(event="portal_verified").exists())

    def test_a_code_that_cannot_be_emailed(self):
        with override_settings(EMAIL_ALLOW_SENDING=False):
            r = self.client.post(self.url("/otp"))
        self.assertEqual((r.status_code, r.json()["code"]), (502, "otp_not_sent"))
        PortalLink.objects.filter(pk=self.link.pk).update(otp_sent_at=None)
        with override_settings(EMAIL_ALLOW_SENDING=False, DEBUG=True):
            r = self.client.post(self.url("/otp"))
        self.assertEqual(r.status_code, 200)
        self.assertIn("devNote", r.json())

    def test_revoke_closes_links_and_sessions(self):
        self.send_code()
        self.verify()
        self.assertEqual(portal.revoke("employee", self.emp.pk, "onboarding"), 1)
        self.assertFalse(PortalSession.objects.filter(revoked_at__isnull=True).exists())
        self.assertEqual(self.client.get(self.url()).status_code, 410)

    def test_the_test_link_for_hr(self):
        r = self.post("portal-test-link", {"email": "me@example.test"})
        self.assertEqual(r.status_code, 201, r.content)
        self.assertIn("/portal-test/", r.json()["url"])
        token = r.json()["url"].rsplit("/", 1)[1]
        self.assertEqual(self.client.get(f"/api/portal/test/{token}").json()["purpose"], "test")


# ─────────────────────────── letters ───────────────────────────


class Letters(Base):
    def test_the_body_format(self):
        body = (
            "# Terms\n"
            "Dear {{name}},\nline two\n\n"
            "- first {{a}}\n- second\n"
            "Manager: {{missing}}\n\n"
            "[[table:Code={{code}};Empty={{missing}};Plain=text]]\n\n"
            "[[signature]]"
        )
        text = letters.render_text(body, {"name": "Priya", "a": "A", "code": "HA1"})
        self.assertNotIn("Manager", text)  # a line whose variables are all empty is left out
        blocks = letters.parse_blocks(text)
        self.assertEqual(
            blocks,
            [
                ("heading", "Terms"),
                ("para", ["Dear Priya,", "line two"]),
                ("bullets", ["first A", "second"]),
                ("table", [("Code", "HA1"), ("Plain", "text")]),
                ("signature",),
            ],
        )
        pdf = letters.build_pdf("OFFER {{name}}", body, {"name": "<Priya & co>"}, "UKT/HR/OFR/2026/0001")
        self.assertTrue(pdf.startswith(b"%PDF"))

    def test_issue_numbers_supersede_and_acknowledge(self):
        first = self.issue()
        second = self.issue()
        year = timezone.now().astimezone(FACTORY_TZ).year
        self.assertEqual(first.ref_no, f"UKT/HR/OFR/{year}/0001")
        self.assertEqual(second.ref_no, f"UKT/HR/OFR/{year}/0002")
        self.assertEqual(RefCounter.objects.get(key=f"UKT/HR/OFR/{year}").value, 2)
        first.refresh_from_db()
        self.assertEqual(first.superseded_by_id, second.pk)
        self.assertTrue(second.pdf.open("rb").read().startswith(b"%PDF"))
        self.assertIn("Priya Sharma", second.rendered_body)
        self.assertIn("25,000.00", second.rendered_body)  # with ₹ where the font has it, else "Rs."
        self.assertEqual(second.ack_status, "not_required")
        with self.assertRaises(HrAutomationError):
            letters.acknowledge(second, True, "Priya", "1.2.3.4")
        policy = self.issue("policy_handbook")
        self.assertEqual(policy.ack_status, "pending")
        letters.acknowledge(policy, True, "Priya Sharma", "1.2.3.4", "Read it")
        policy.refresh_from_db()
        self.assertEqual((policy.ack_status, policy.ack_name, policy.ack_ip), ("accepted", "Priya Sharma", "1.2.3.4"))
        with self.assertRaises(HrAutomationError) as again:
            letters.acknowledge(policy, False, "Priya", "")
        self.assertEqual(again.exception.code, "already_acknowledged")
        letters.revoke(second, "Wrong salary", by="Tester")
        self.assertEqual(self.get(f"letters/{second.pk}/pdf").status_code, 200)
        rows = self.get("letters", refType="employee", refId=self.emp.pk).json()
        self.assertEqual(len(rows), 3)
        self.assertEqual(next(r for r in rows if r["id"] == second.pk)["revokedAt"] is not None, True)
        self.assertEqual(
            {e.event for e in ActivityEntry.objects.all()}, {"letter_issued", "letter_accepted", "letter_revoked"}
        )

    def test_defaults_are_created_once(self):
        self.assertEqual(letters.ensure_defaults(), 16)
        self.assertEqual(letters.ensure_defaults(), 0)
        LetterTemplate.objects.get(module="offboarding", key="farewell_letter").delete()
        self.assertEqual(letters.ensure_defaults(), 0)
        self.assertFalse(LetterTemplate.objects.filter(key="farewell_letter").exists())
        for tpl in LetterTemplate.objects.all():  # every default prints
            pdf = letters.build_pdf(tpl.title, tpl.body, variables.sample_values(tpl.module, "test"), "X/1")
            self.assertTrue(pdf.startswith(b"%PDF"), tpl.key)

    def test_issue_and_revoke_endpoints(self):
        tpl = self.template("appointment_letter")
        r = self.post(
            "letters",
            {
                "templateId": tpl.pk,
                "refType": "employee",
                "refId": self.emp.pk,
                "values": {"probation_period": "6 months"},
            },
        )
        self.assertEqual(r.status_code, 201, r.content)
        letter = IssuedLetter.objects.get(pk=r.json()["id"])
        self.assertIn("6 months", letter.rendered_body)
        self.assertEqual(letter.employee_id, self.emp.pk)
        self.assertEqual(self.post(f"letters/{letter.pk}/revoke", {}).json()["code"], "reason")
        r = self.post(f"letters/{letter.pk}/revoke", {"reason": "Reissue"})
        self.assertEqual(r.json()["revokedReason"], "Reissue")


class TemplateApi(Base):
    def test_list_seeds_create_update_versions_delete(self):
        rows = self.get("letter-templates").json()
        self.assertEqual(len(rows), 16)
        self.assertEqual(len(self.get("letter-templates", module="offboarding").json()), 9)
        body = {
            "module": "recruitment",
            "key": "interview_call",
            "name": "Interview call",
            "title": "INTERVIEW CALL LETTER",
            "body": "Dear {{candidate_name}},\n\nPlease come.",
            "refPrefix": "int",
            "requiresAck": False,
        }
        r = self.post("letter-templates", body)
        self.assertEqual(r.status_code, 201, r.content)
        created = r.json()
        self.assertEqual((created["refPrefix"], created["version"], created["body"][:4]), ("INT", 1, "Dear"))
        self.assertEqual(self.post("letter-templates", body).json()["code"], "duplicate")
        self.assertEqual(self.post("letter-templates", {**body, "key": "Bad Key"}).json()["code"], "key")
        pk = created["id"]
        r = self.put(f"letter-templates/{pk}", {"body": "Dear {{candidate_name}},\n\nPlease come at 10."})
        self.assertEqual(r.json()["version"], 2)
        self.assertEqual(self.put(f"letter-templates/{pk}", {"isActive": False}).json()["version"], 2)
        versions = self.get(f"letter-templates/{pk}/versions").json()
        self.assertEqual([v["version"] for v in versions], [2, 1])
        self.assertIn("Please come.", versions[1]["body"])
        self.assertEqual(self.get(f"letter-templates/{pk}").json()["isActive"], False)
        preview = self.post(f"letter-templates/{pk}/preview", {"title": "DRAFT"})
        self.assertEqual(preview["Content-Type"], "application/pdf")
        self.assertTrue(preview.content.startswith(b"%PDF"))
        self.assertEqual(self.client.delete(f"{BASE}/letter-templates/{pk}", **self.hr).status_code, 204)
        used = self.template("relieving_letter", module="offboarding")
        self.issue_for(used)
        r = self.client.delete(f"{BASE}/letter-templates/{used.pk}", **self.hr)
        self.assertEqual((r.status_code, r.json()["code"]), (409, "in_use"))

    def issue_for(self, tpl):
        return letters.issue(
            tpl, module=tpl.module, ref_type="employee", ref_id=self.emp.pk, values={}, issued_by="Tester"
        )

    def test_an_inactive_template_issues_nothing(self):
        tpl = self.template()
        tpl.is_active = False
        tpl.save()
        with self.assertRaises(HrAutomationError) as refused:
            self.issue_for(tpl)
        self.assertEqual(refused.exception.code, "inactive")


# ─────────────────────────── variables, activity, settings ───────────────────────────


class VariablesAndSettings(Base):
    def test_variables_and_context(self):
        names = [v["name"] for v in self.get("variables", module="onboarding", refType="employee").json()]
        self.assertIn("company_name", names)
        self.assertIn("employee_name", names)
        self.assertIn("probation_period", names)
        values = variables.context("onboarding", "employee", self.emp.pk)
        self.assertEqual((values["employee_name"], values["department"]), ("Priya Sharma", "Weaving"))
        self.assertEqual((values["company_name"], values["joining_date"]), ("Acme Mills", "01 December 2026"))
        self.assertEqual(values["unit"], "U-1")
        self.assertEqual(variables.render("Hi {{employee_name}} {{nope}}!", values), "Hi Priya Sharma !")
        self.assertNotIn("employee_name", variables.context("onboarding", "employee", 999999))

    def test_settings_read_save_and_validate(self):
        body = self.get("settings").json()
        self.assertEqual((body["queueEnabled"], body["retryMinutes"], body["maxAttempts"]), (True, 15, 3))
        self.assertIsNone(body["sendingHoursStart"])
        self.assertTrue(body["canChange"])
        r = self.put(
            "settings",
            {
                "retryMinutes": 30,
                "sendingHoursStart": "09:00",
                "sendingHoursEnd": "18:30",
                "defaultCc": "a@example.test, b@example.test",
                "offboardingEmailsEnabled": False,
            },
        )
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual((body["retryMinutes"], body["sendingHoursEnd"]), (30, "18:30"))
        self.assertEqual(body["defaultCc"], "a@example.test, b@example.test")
        self.assertFalse(EmailSettings.get().offboarding_emails_enabled)
        self.assertEqual(self.put("settings", {"retryMinutes": 0}).json()["code"], "retryMinutes")
        self.assertEqual(self.put("settings", {"sendingHoursEnd": ""}).json()["code"], "sendingHours")
        self.assertEqual(self.put("settings", {"defaultCc": "nope"}).json()["code"], "invalid_email")
        self.assertEqual(self.put("settings", {"sendingHoursStart": "25:00"}).json()["code"], "sendingHoursStart")

    def test_activity_endpoint(self):
        self.issue()
        rows = self.get("activity", module="onboarding", refType="employee", refId=self.emp.pk).json()
        self.assertEqual(rows[0]["event"], "letter_issued")
        self.assertEqual(rows[0]["actorName"], "Tester")


# ─────────────────────────── permissions ───────────────────────────


class Permissions(Base):
    def test_salary_figures_only_for_accounts_that_may_see_salaries(self):
        # lead review 2026-11-28: a Recruitment-only role must never read a salary through a preview or a variable
        body = {
            "module": "recruitment",
            "refType": "employee",
            "refId": self.emp.pk,
            "subject": "x",
            "body": "Pay {{fixed_salary}} / basic {{salary_basic}} for {{employee_name}}",
        }
        recruiter = self.login({"recruitment": "edit"})
        text = self.post("emails/preview", body, headers=recruiter).json()["text"]
        self.assertIn("for Priya Sharma", text)
        self.assertNotIn("25,000", text)
        names = {v["name"] for v in self.get("variables", headers=recruiter, refType="employee").json()}
        self.assertNotIn("salary_basic", names)
        self.assertIn("employee_name", names)
        # the super admin (salary access) gets them
        self.assertIn("25,000", self.post("emails/preview", body).json()["text"])
        self.assertIn("salary_basic", {v["name"] for v in self.get("variables", refType="employee").json()})

    def test_salary_letters_only_for_accounts_that_may_see_salaries(self):
        letter = self.issue("offer_letter")  # salary-related
        recruiter = self.login({"recruitment": "edit"})
        r = self.get(f"letters/{letter.pk}/pdf", headers=recruiter)
        self.assertEqual((r.status_code, r.json()["code"]), (403, "salary_hidden"))
        tpl = self.template("offer_letter")
        r = self.post("letters", {"templateId": tpl.pk, "refType": "employee", "refId": self.emp.pk}, headers=recruiter)
        self.assertEqual((r.status_code, r.json()["code"]), (403, "salary_hidden"))
        # a letter with no salary figures is fine for them; the super admin opens the offer letter
        plain = self.template("joining_report")
        r = self.post(
            "letters", {"templateId": plain.pk, "refType": "employee", "refId": self.emp.pk}, headers=recruiter
        )
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(self.get(f"letters/{letter.pk}/pdf").status_code, 200)

    def test_view_reads_and_previews_but_never_sends_or_edits(self):
        viewer = self.login({"recruitment": "view"})
        self.assertEqual(self.get("emails", headers=viewer).status_code, 200)
        self.assertEqual(self.get("letter-templates", headers=viewer).status_code, 200)
        preview = self.post("emails/preview", {"module": "recruitment", "subject": "x", "body": "y"}, headers=viewer)
        self.assertEqual(preview.status_code, 200, preview.content)
        tpl = LetterTemplate.objects.first()
        self.assertEqual(self.post(f"letter-templates/{tpl.pk}/preview", {}, headers=viewer).status_code, 200)
        with mock.patch(SMTP) as smtp:
            r = self.post("emails/compose", {"to": "a@example.test", "subject": "s", "body": "b"}, headers=viewer)
        self.assertEqual(r.status_code, 403)
        smtp.assert_not_called()
        self.assertEqual(self.put(f"letter-templates/{tpl.pk}", {"name": "x"}, headers=viewer).status_code, 403)
        self.assertEqual(self.put("settings", {"retryMinutes": 20}, headers=viewer).status_code, 403)
        self.assertFalse(self.get("settings", headers=viewer).json()["canChange"])

    def test_edit_sends_hidden_sees_nothing_and_settings_have_their_own_key(self):
        editor = self.login({"recruitment": "edit", "recruitment.settings": "view"})
        with mock.patch(SMTP):
            r = self.post("emails/compose", {"to": "a@example.test", "subject": "s", "body": "b"}, headers=editor)
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(self.put("settings", {"retryMinutes": 20}, headers=editor).status_code, 403)
        hidden = self.login({"recruitment": "edit", "recruitment.communication": "hidden"})
        self.assertEqual(self.get("emails", headers=hidden).status_code, 403)
        self.assertEqual(
            self.get("settings", headers=hidden).status_code, 200
        )  # recruitment.settings follows recruitment

    def test_a_branch_login_works_on_its_own_branch_only(self):
        branch_user = self.login({"recruitment": "edit", "recruitment.settings": "edit"}, branch=self.branch)
        with mock.patch(SMTP):
            mine = self.post(
                "emails/compose",
                {"to": "a@example.test", "subject": "s", "body": "b", "employeeId": self.emp.pk},
                headers=branch_user,
            )
            theirs = self.post(
                "emails/compose",
                {
                    "to": "a@example.test",
                    "subject": "s",
                    "body": "b",
                    "refType": "employee",
                    "refId": self.other_emp.pk,
                },
                headers=branch_user,
            )
        self.assertEqual(mine.status_code, 201, mine.content)
        self.assertEqual(theirs.status_code, 404)
        r = self.put("settings", {"retryMinutes": 20}, headers=branch_user)
        self.assertEqual((r.status_code, r.json()["code"]), (403, "branch_scope"))

    def test_the_paths_resolve_to_the_new_keys(self):
        from .permission_registry import is_read_only_post, resolve_module

        self.assertEqual(resolve_module("hr-automation/emails/compose"), "recruitment.communication")
        self.assertEqual(resolve_module("hr-automation/settings"), "recruitment.settings")
        self.assertIsNone(resolve_module("portal/onboarding/abc"))
        self.assertTrue(is_read_only_post("hr-automation/emails/preview"))
        self.assertTrue(is_read_only_post("hr-automation/letter-templates/7/preview"))
        self.assertFalse(is_read_only_post("hr-automation/emails/compose"))
