"""The shared HR Automation engine (Phase 1, owner 2026-11-28): the tables Staff Onboarding, Staff Offboarding and Recruitment
all use. The rules live in api/hr_automation/; these are only the tables.

    EmailAttachment        the files an hr-automation / hand-written email carried, kept so HR can download and resend them
    AutomationJob          the persistent email queue: one row per automatic email (a reminder, a notice), idempotent by
                           event_key, retried, cancelled when the stage it belongs to is done
    PortalLink / Session   a secure external link (candidate onboarding, offboarding, exit clearance) opened with a
                           one-time code e-mailed to the person; only hashes are stored
    LetterTemplate (+Version), IssuedLetter
                           HR-editable letter wording (offer letter, relieving letter ...), its history, and every letter
                           issued from it (a numbered PDF, acknowledgement, revocation, superseding)
    ActivityEntry          the timeline of one record (an onboarding candidate, a resignation, an applicant)
    RefCounter             atomic running numbers (ONB-2026, UKT/HR/OFR/2026 ...)
    HrAutomationSettings   one row: the queue switch, retries, sending hours, link / code / session lifetimes, default Cc
"""

from django.db import models

from .core import Employee
from .mail import EmailMessageLog


class EmailAttachment(models.Model):
    """One file an email carried. Only hr-automation sends and hand-written (compose) emails keep their files
    (send_email(keep_attachments=True)); every other module keeps just the names on EmailMessageLog.attachment_name, so a
    bulk salary-slip run never stores a thousand PDFs twice."""

    log = models.ForeignKey(EmailMessageLog, on_delete=models.CASCADE, related_name="attachments")
    filename = models.TextField()
    content_type = models.TextField(blank=True, default="")
    size = models.IntegerField(default=0)
    file = models.FileField(upload_to="email_attachments/%Y/%m/", max_length=255)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "email_attachments"
        ordering = ["id"]


class AutomationJob(models.Model):
    """One automatic email waiting in (or gone through) the queue. `event_key` is unique ("onboarding:12:reminder_1"), so
    scheduling the same event twice never makes two emails; `stage` names the step a reminder belongs to, so completing
    that step cancels its reminders. queue.tick() claims due rows under a row lock (status -> sending) before sending, so
    two ticks can never send the same row."""

    STATUS_SCHEDULED = "scheduled"
    STATUS_SENDING = "sending"
    STATUS_SENT = "sent"
    STATUS_FAILED = "failed"
    STATUS_CANCELLED = "cancelled"
    STATUS_SKIPPED = "skipped"
    STATUSES = (STATUS_SCHEDULED, STATUS_SENDING, STATUS_SENT, STATUS_FAILED, STATUS_CANCELLED, STATUS_SKIPPED)

    module = models.TextField(default="other")  # onboarding | offboarding | recruitment | other
    ref_type = models.TextField(blank=True, default="")
    ref_id = models.IntegerField(null=True, blank=True)
    stage = models.TextField(blank=True, default="")
    event_key = models.TextField(unique=True)
    email_type = models.TextField()  # an email_catalog key
    to_emails = models.TextField(blank=True, default="")  # comma-separated
    cc_emails = models.TextField(blank=True, default="")
    recipient_name = models.TextField(blank=True, default="")
    params = models.JSONField(default=dict, blank=True)
    attachments = models.JSONField(default=dict, blank=True)  # e.g. {"letterIds": [3, 4]}
    due_at = models.DateTimeField(db_index=True)
    status = models.TextField(default=STATUS_SCHEDULED)
    attempts = models.IntegerField(default=0)
    max_attempts = models.IntegerField(default=3)
    last_error = models.TextField(blank=True, default="")
    sent_log = models.ForeignKey(EmailMessageLog, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    cancelled_reason = models.TextField(blank=True, default="")
    created_by = models.TextField(blank=True, default="system")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "automation_jobs"
        ordering = ["due_at", "id"]
        indexes = [
            models.Index(fields=["status", "due_at"], name="automation_job_status_due"),
            models.Index(fields=["module", "ref_type", "ref_id"], name="automation_job_ref"),
        ]


class PortalLink(models.Model):
    """A secure external link e-mailed to a person who has no HRMS login (a joining candidate, a leaving employee). Only a
    SHA-256 of the token is stored; the link expires, a newer link for the same record and purpose revokes it, and it opens
    only after a 6-digit code e-mailed to `email` (stored as a keyed hash) is entered."""

    PURPOSE_ONBOARDING = "onboarding"
    PURPOSE_OFFBOARDING = "offboarding"
    PURPOSE_EXIT_CLEARANCE = "exit_clearance"
    PURPOSE_SETTLEMENT_REVIEW = "settlement_review"  # Phase 3: an external reviewer of a full & final settlement
    PURPOSE_TEST = "test"
    PURPOSES = (
        PURPOSE_ONBOARDING,
        PURPOSE_OFFBOARDING,
        PURPOSE_EXIT_CLEARANCE,
        PURPOSE_SETTLEMENT_REVIEW,
        PURPOSE_TEST,
    )

    purpose = models.TextField()
    ref_type = models.TextField(blank=True, default="")
    ref_id = models.IntegerField(null=True, blank=True)
    email = models.TextField()
    token_hash = models.CharField(max_length=64, unique=True)
    created_by = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    revoked_at = models.DateTimeField(null=True, blank=True)
    first_opened_at = models.DateTimeField(null=True, blank=True)
    last_opened_at = models.DateTimeField(null=True, blank=True)
    open_count = models.IntegerField(default=0)
    otp_hash = models.TextField(blank=True, default="")
    otp_expires_at = models.DateTimeField(null=True, blank=True)
    otp_sent_at = models.DateTimeField(null=True, blank=True)
    otp_attempts = models.IntegerField(default=0)
    otp_verified_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "portal_links"
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["purpose", "ref_type", "ref_id"], name="portal_link_ref")]


class PortalSession(models.Model):
    """A verified visit to a portal link (after the one-time code): the browser sends the raw session in the
    X-Portal-Session header; only its SHA-256 is stored."""

    link = models.ForeignKey(PortalLink, on_delete=models.CASCADE, related_name="sessions")
    session_hash = models.CharField(max_length=64, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    last_seen_at = models.DateTimeField(null=True, blank=True)
    ip = models.TextField(blank=True, default="")
    user_agent = models.TextField(blank=True, default="")
    revoked_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "portal_sessions"
        ordering = ["-created_at", "-id"]


class LetterTemplate(models.Model):
    """HR-editable letter wording (Recruitment -> Settings -> Letter templates). The body is plain text with a small format
    (hr_automation/letters.py): blank lines between paragraphs, "# " headings, "- " bullets, **bold**, {{variables}},
    [[signature]] and [[table:label=value;...]]. Every change of the title or body is a new version, kept in
    LetterTemplateVersion; an issued letter records the version it was made from."""

    module = models.TextField()  # onboarding | offboarding | recruitment | other
    key = models.TextField()  # slug, unique within the module
    name = models.TextField()
    description = models.TextField(blank=True, default="")
    body = models.TextField(blank=True, default="")
    title = models.TextField(blank=True, default="")  # the heading printed on the letter ("OFFER LETTER")
    ref_prefix = models.TextField(blank=True, default="LTR")  # OFR -> ref no UKT/HR/OFR/2026/0001
    requires_ack = models.BooleanField(default=False)
    salary_related = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)
    version = models.IntegerField(default=1)
    updated_by = models.TextField(blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "letter_templates"
        ordering = ["module", "name", "id"]
        constraints = [models.UniqueConstraint(fields=["module", "key"], name="letter_template_module_key_uniq")]


class LetterTemplateVersion(models.Model):
    template = models.ForeignKey(LetterTemplate, on_delete=models.CASCADE, related_name="versions")
    version = models.IntegerField()
    title = models.TextField(blank=True, default="")
    body = models.TextField(blank=True, default="")
    saved_by = models.TextField(blank=True, default="")
    saved_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "letter_template_versions"
        ordering = ["-version", "-id"]


class IssuedLetter(models.Model):
    """A letter issued from a template: its running reference number, the text as rendered, the PDF, who issued it, the
    email it went out with, and the person's acknowledgement when the template needs one. Issuing the same template for
    the same record again supersedes the earlier letter; HR can revoke one (with a reason)."""

    ACK_PENDING = "pending"
    ACK_ACCEPTED = "accepted"
    ACK_DECLINED = "declined"
    ACK_NOT_REQUIRED = "not_required"

    template = models.ForeignKey(LetterTemplate, on_delete=models.PROTECT, related_name="issued")
    template_version = models.IntegerField(default=1)
    module = models.TextField()
    ref_type = models.TextField(blank=True, default="")
    ref_id = models.IntegerField(null=True, blank=True)
    employee = models.ForeignKey(
        Employee, null=True, blank=True, on_delete=models.SET_NULL, related_name="issued_letters"
    )
    ref_no = models.TextField(unique=True)
    title = models.TextField(blank=True, default="")
    rendered_body = models.TextField(blank=True, default="")
    pdf = models.FileField(upload_to="issued_letters/%Y/%m/", max_length=255, blank=True, default="")
    issued_by = models.TextField(blank=True, default="")
    issued_at = models.DateTimeField(auto_now_add=True)
    sent_log = models.ForeignKey(EmailMessageLog, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    requires_ack = models.BooleanField(default=False)
    ack_status = models.TextField(default=ACK_NOT_REQUIRED)
    acknowledged_at = models.DateTimeField(null=True, blank=True)
    ack_name = models.TextField(blank=True, default="")
    ack_ip = models.TextField(blank=True, default="")
    ack_remark = models.TextField(blank=True, default="")
    revoked_at = models.DateTimeField(null=True, blank=True)
    revoked_reason = models.TextField(blank=True, default="")
    superseded_by = models.ForeignKey("self", null=True, blank=True, on_delete=models.SET_NULL, related_name="+")

    class Meta:
        db_table = "issued_letters"
        ordering = ["-issued_at", "-id"]
        indexes = [models.Index(fields=["module", "ref_type", "ref_id"], name="issued_letter_ref")]


class ActivityEntry(models.Model):
    """One line of a record's timeline: an email sent, a letter issued, a portal opened, a stage done."""

    module = models.TextField()
    ref_type = models.TextField(blank=True, default="")
    ref_id = models.IntegerField(null=True, blank=True)
    event = models.TextField()  # machine key: email_sent, letter_issued, portal_verified ...
    title = models.TextField()
    detail = models.TextField(blank=True, default="")
    actor_type = models.TextField(default="system")  # hr | system | candidate | employee | department | hod | md
    actor_name = models.TextField(blank=True, default="")
    data = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "hr_activity"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["module", "ref_type", "ref_id", "created_at"], name="hr_activity_ref_time"),
        ]


class RefCounter(models.Model):
    """A running number per key ("ONB-2026", "UKT/HR/OFR/2026"): hr_automation.refs.next_ref() increments it under a row
    lock, so two letters issued at the same moment never share a number."""

    key = models.TextField(unique=True)
    value = models.IntegerField(default=0)

    class Meta:
        db_table = "hr_ref_counters"


class HrAutomationSettings(models.Model):
    """One row (pk=1): how the engine behaves. Recruitment -> Settings -> Automation; company-wide."""

    queue_enabled = models.BooleanField(default=True)
    retry_minutes = models.IntegerField(default=15)
    max_attempts = models.IntegerField(default=3)
    # India time; both empty = any time. A scheduled email due outside the window waits for it.
    sending_hours_start = models.TimeField(null=True, blank=True)
    sending_hours_end = models.TimeField(null=True, blank=True)
    portal_link_days = models.IntegerField(default=7)
    otp_minutes = models.IntegerField(default=10)
    otp_max_attempts = models.IntegerField(default=5)
    session_hours = models.IntegerField(default=12)
    default_cc = models.TextField(blank=True, default="")  # comma list, added to every hr-automation email
    hr_notify_emails = models.TextField(blank=True, default="")  # who gets the engine's notices to HR
    # the default letter templates already created once (module:key), so a default HR deleted is not created again
    seeded_letters = models.JSONField(default=list, blank=True)
    updated_by = models.TextField(blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "hr_automation_settings"

    @classmethod
    def get(cls) -> "HrAutomationSettings":
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj
