"""Forms - employee data collection & verification (owner brief 2026-12-01; the rules live in api/forms_module/, the
profile fields a form may fill in api/employee_fields.py). Additive tables only (migration 0207).

    FormDefinition         one form: title, the public link's token, kind (the default "Employee Master Data" form or a
                           custom one), mode, status / enabled / window, audience
    FormSection            a header that groups fields
    FormField              one question: type, options, required, validation and the profile field it fills (mapping)
    FormSubmission         one employee's answers to a form (version 2+ after a correction / a re-send)
    FormSubmissionValue    one answer: the profile value when it was sent, the new value or file, HR's decision, and
                           what "Apply to profile" overwrote (applied_old_value: the old value is never lost)
    FormAccessAttempt      every identity check on a public link (employee code + date of birth), for the lockout and
                           the audit; rows older than ATTEMPT_RETENTION_DAYS are pruned
"""

from django.db import models
from django.db.models import Q

from .core import Employee


class FormDefinition(models.Model):
    KIND_MASTER = "master_data"
    KIND_CUSTOM = "custom"
    KINDS = (KIND_MASTER, KIND_CUSTOM)
    MODES = ("missing_only", "verify_existing", "custom_fields")
    STATUSES = ("draft", "open", "closed")
    AUDIENCES = ("all", "filters", "selected")

    title = models.TextField()
    description = models.TextField(blank=True, default="")
    # the public link part (/f/<token>): unguessable, replaced by "Regenerate link" (the old link stops at once)
    token = models.TextField(unique=True)
    kind = models.TextField(default=KIND_CUSTOM)
    mode = models.TextField(default="custom_fields")
    status = models.TextField(default="draft", db_index=True)
    enabled = models.BooleanField(default=True)
    opens_at = models.DateTimeField(null=True, blank=True)
    closes_at = models.DateTimeField(null=True, blank=True)
    closed_message = models.TextField(blank=True, default="")
    audience_type = models.TextField(default="all")
    audience_filters = models.JSONField(default=dict, blank=True)  # {employmentType, branchIds, departmentIds}
    audience_employee_ids = models.JSONField(default=list, blank=True)
    allow_resubmit_while_pending = models.BooleanField(default=False)
    link_regenerated_at = models.DateTimeField(null=True, blank=True)
    created_by = models.TextField(blank=True, default="")
    updated_by = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "form_definitions"
        ordering = ["-created_at", "-id"]
        constraints = [
            # one default "Employee Master Data" form
            models.UniqueConstraint(fields=["kind"], condition=Q(kind="master_data"), name="forms_one_master_form"),
        ]


class FormSection(models.Model):
    form = models.ForeignKey(FormDefinition, on_delete=models.CASCADE, related_name="sections")
    title = models.TextField(blank=True, default="")
    description = models.TextField(blank=True, default="")
    order = models.IntegerField(default=0)

    class Meta:
        db_table = "form_sections"
        ordering = ["order", "id"]


class FormField(models.Model):
    TYPES = ("text", "textarea", "number", "date", "dropdown", "checkbox", "multi_checkbox", "file", "phone", "email")

    form = models.ForeignKey(FormDefinition, on_delete=models.CASCADE, related_name="fields")
    section = models.ForeignKey(FormSection, on_delete=models.CASCADE, related_name="fields", null=True, blank=True)
    label = models.TextField()
    help = models.TextField(blank=True, default="")
    type = models.TextField(default="text")
    options = models.JSONField(default=list, blank=True)  # ["A", "B"] for dropdown / multi_checkbox
    required = models.BooleanField(default=False)
    order = models.IntegerField(default=0)
    # an employee_fields.CATALOG key, or null: a custom field kept only in the submission
    mapping = models.TextField(null=True, blank=True)
    validation = models.JSONField(default=dict, blank=True)  # {min, max, minLength, maxLength, regex, regexMessage}

    class Meta:
        db_table = "form_fields"
        ordering = ["order", "id"]


class FormSubmission(models.Model):
    STATUSES = (
        "pending",
        "approved",
        "rejected",
        "partially_approved",
        "correction_requested",
        "applied",
        "partially_applied",
    )

    form = models.ForeignKey(FormDefinition, on_delete=models.CASCADE, related_name="submissions")
    employee = models.ForeignKey(Employee, on_delete=models.CASCADE, related_name="form_submissions")
    status = models.TextField(default="pending", db_index=True)
    version = models.IntegerField(default=1)
    # the submission this one replaced (a correction or a re-send); the replaced one gets superseded_at
    previous = models.ForeignKey("self", null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    superseded_at = models.DateTimeField(null=True, blank=True)
    mode = models.TextField(default="custom_fields")  # the form's mode when it was sent
    submitted_at = models.DateTimeField(auto_now_add=True)
    ip_address = models.TextField(blank=True, default="")
    reviewed_by = models.TextField(blank=True, default="")
    reviewed_at = models.DateTimeField(null=True, blank=True)
    remark = models.TextField(blank=True, default="")
    correction_remark = models.TextField(blank=True, default="")
    correction_field_ids = models.JSONField(default=list, blank=True)
    correction_requested_by = models.TextField(blank=True, default="")
    correction_requested_at = models.DateTimeField(null=True, blank=True)
    applied_by = models.TextField(blank=True, default="")
    applied_at = models.DateTimeField(null=True, blank=True)
    history = models.JSONField(default=list, blank=True)  # [{at, by, action, detail}]

    class Meta:
        db_table = "form_submissions"
        ordering = ["-submitted_at", "-id"]
        indexes = [models.Index(fields=["form", "employee"], name="form_submission_form_emp")]


class FormSubmissionValue(models.Model):
    submission = models.ForeignKey(FormSubmission, on_delete=models.CASCADE, related_name="values")
    # the question; a field removed from the form later leaves the answer with its snapshot below
    field = models.ForeignKey(FormField, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    field_label = models.TextField(blank=True, default="")
    field_type = models.TextField(blank=True, default="text")
    field_mapping = models.TextField(null=True, blank=True)
    section_title = models.TextField(blank=True, default="")
    order = models.IntegerField(default=0)
    # the profile value when the employee sent this (masked for a sensitive field); null for a custom field
    existing_value = models.JSONField(null=True, blank=True)
    new_value = models.JSONField(null=True, blank=True)
    change_kind = models.TextField(default="custom")  # added | modified | same | custom
    file = models.FileField(upload_to="form_uploads/%Y/%m/", max_length=255, blank=True, default="")
    file_name = models.TextField(blank=True, default="")
    file_content_type = models.TextField(blank=True, default="")
    file_size = models.IntegerField(default=0)
    decision = models.TextField(default="pending")  # pending | approved | rejected
    remark = models.TextField(blank=True, default="")
    decided_by = models.TextField(blank=True, default="")
    decided_at = models.DateTimeField(null=True, blank=True)
    applied_at = models.DateTimeField(null=True, blank=True)
    applied_by = models.TextField(blank=True, default="")
    # the exact profile value "Apply to profile" replaced (kept unmasked so a change can always be put back)
    applied_old_value = models.JSONField(null=True, blank=True)

    class Meta:
        db_table = "form_submission_values"
        ordering = ["order", "id"]


class FormAccessAttempt(models.Model):
    form = models.ForeignKey(FormDefinition, null=True, blank=True, on_delete=models.CASCADE, related_name="+")
    employee_code = models.TextField(blank=True, default="")  # as typed (normalised), whether or not it exists
    employee = models.ForeignKey(Employee, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    ip_address = models.TextField(blank=True, default="")
    success = models.BooleanField(default=False)
    # ok | wrong | locked | closed | not_in_audience
    outcome = models.TextField(default="wrong")
    user_agent = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        db_table = "form_access_attempts"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["form", "employee_code", "created_at"], name="form_attempt_code"),
            models.Index(fields=["ip_address", "created_at"], name="form_attempt_ip"),
        ]
