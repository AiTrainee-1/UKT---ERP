"""Recruitment & Workforce (Phase 4, owner 2026-11-28/30): the tables headcount planning, hiring requirements, interviews and
the recruitment settings use. The rules live in api/recruitment_plus/; these are only the tables. Job openings and
applicants are the existing Job / Applicant tables (models/recruitment.py) with additive columns (migration 0202).

    HeadcountPosition     the sanctioned headcount of a department (designation null = the department's total) or of one
                          of its designations, per unit and employment type
    HeadcountChange       every change of a sanctioned figure (before, after, who, why)
    HiringRequisition     a hiring requirement ("REQ-2026-0001"): raised, approved by HR (and the MD when Settings ask),
                          opened as job openings, filled by the onboarding inserts linked to it
    Interview             one interview round of an applicant: schedule, interviewers, feedback, recommendation
    RecruitmentSettings   one row: MD step, careers page, acknowledgement email, AI screening, interviews, retention
"""

from django.db import models
from django.db.models import F, Value
from django.db.models.functions import Coalesce

from .core import Branch, Department, Designation
from .mail import EmailMessageLog
from .recruitment import Applicant, ResignationRequest


class HeadcountPosition(models.Model):
    """The sanctioned figure of one position: a department's total (designation null) or one designation of it. Unique per
    (department, designation, unit, employment type); a null designation / unit counts as one value (the expression
    constraint below), so a department has at most one total row."""

    department = models.ForeignKey(Department, on_delete=models.CASCADE, related_name="headcount_positions")
    designation = models.ForeignKey(
        Designation, null=True, blank=True, on_delete=models.CASCADE, related_name="headcount_positions"
    )
    branch = models.ForeignKey(Branch, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    employment_type = models.TextField(default="staff", db_default="staff")  # staff | production
    sanctioned = models.IntegerField(default=0, db_default=0)
    notes = models.TextField(blank=True, default="", db_default="")
    effective_from = models.DateField(null=True, blank=True)
    updated_by = models.TextField(blank=True, default="", db_default="")
    updated_at = models.DateTimeField(auto_now=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "headcount_positions"
        ordering = ["department_id", "designation_id", "id"]
        constraints = [
            models.UniqueConstraint(
                F("department"),
                Coalesce(F("designation"), Value(0)),
                Coalesce(F("branch"), Value(0)),
                F("employment_type"),
                name="headcount_position_uniq",
            ),
        ]


class HeadcountChange(models.Model):
    """One change of a sanctioned figure (also a position removed: after = 0 with removed=True). The names are copied, so
    the history stays readable after a department or designation is renamed or deleted."""

    position = models.ForeignKey(
        HeadcountPosition, null=True, blank=True, on_delete=models.SET_NULL, related_name="changes"
    )
    department = models.ForeignKey(Department, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    department_name = models.TextField(blank=True, default="")
    designation = models.ForeignKey(Designation, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    designation_title = models.TextField(blank=True, default="")
    branch = models.ForeignKey(Branch, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    branch_name = models.TextField(blank=True, default="")
    employment_type = models.TextField(default="staff")
    old_value = models.IntegerField(null=True, blank=True)
    new_value = models.IntegerField(default=0)
    removed = models.BooleanField(default=False)
    notes = models.TextField(blank=True, default="")
    source = models.TextField(default="headcount")  # headcount (the planning page) | required_roles (the old endpoint)
    changed_by = models.TextField(blank=True, default="")
    changed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "headcount_changes"
        ordering = ["-changed_at", "-id"]


class HiringRequisition(models.Model):
    """A hiring requirement. Statuses and their order: recruitment_plus/constants.py. `approval_trail` = [{step, role,
    decision, by, at, comment}] (raised, submitted, HR, MD, hold, reopen ...)."""

    ref_no = models.TextField(unique=True)  # REQ-2026-0001 (hr_automation.refs.next_ref("REQ-2026"))
    department = models.ForeignKey(
        Department, null=True, blank=True, on_delete=models.SET_NULL, related_name="hiring_requisitions"
    )
    designation = models.ForeignKey(
        Designation, null=True, blank=True, on_delete=models.SET_NULL, related_name="hiring_requisitions"
    )
    branch = models.ForeignKey(Branch, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    employment_type = models.TextField(default="staff")
    title = models.TextField(blank=True, default="")
    count = models.IntegerField(default=1)
    reason = models.TextField(default="new_position")  # new_position | replacement | expansion | temporary
    replacement_for = models.ForeignKey(
        ResignationRequest, null=True, blank=True, on_delete=models.SET_NULL, related_name="replacement_requisitions"
    )
    priority = models.TextField(default="normal")  # low | normal | high | urgent
    required_by = models.DateField(null=True, blank=True)
    salary_min = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    salary_max = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    experience_min = models.DecimalField(max_digits=4, decimal_places=1, null=True, blank=True)
    experience_max = models.DecimalField(max_digits=4, decimal_places=1, null=True, blank=True)
    qualification = models.TextField(blank=True, default="")
    skills = models.JSONField(default=list, blank=True)
    job_description = models.TextField(blank=True, default="")
    notes = models.TextField(blank=True, default="")
    status = models.TextField(default="draft", db_index=True)
    status_changed_at = models.DateTimeField(null=True, blank=True)
    status_before_hold = models.TextField(blank=True, default="")
    filled_count = models.IntegerField(default=0)
    approval_trail = models.JSONField(default=list, blank=True)
    raised_by = models.TextField(blank=True, default="")
    raised_role = models.TextField(default="hr")  # hr | hod | md | system
    submitted_at = models.DateTimeField(null=True, blank=True)
    approved_at = models.DateTimeField(null=True, blank=True)
    approved_by = models.TextField(blank=True, default="")
    md_status = models.TextField(blank=True, default="")  # "" | pending | approved | rejected
    md_by = models.TextField(blank=True, default="")
    md_at = models.DateTimeField(null=True, blank=True)
    md_comment = models.TextField(blank=True, default="")
    hold_reason = models.TextField(blank=True, default="")
    cancel_reason = models.TextField(blank=True, default="")
    reject_reason = models.TextField(blank=True, default="")
    filled_at = models.DateTimeField(null=True, blank=True)
    auto_created = models.BooleanField(default=False)  # the automatic replacement draft of an accepted resignation
    created_by = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "hiring_requisitions"
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["status", "branch"], name="hiring_req_status_branch")]


class Interview(models.Model):
    """One interview round of an applicant. `interviewers` = [{name, employeeId?, email?}]."""

    applicant = models.ForeignKey(Applicant, on_delete=models.CASCADE, related_name="interview_rounds")
    round = models.IntegerField(default=1)
    title = models.TextField(blank=True, default="")
    scheduled_at = models.DateTimeField(db_index=True)
    duration_min = models.IntegerField(default=30)
    mode = models.TextField(default="in_person")  # in_person | phone | video
    location_or_link = models.TextField(blank=True, default="")
    interviewers = models.JSONField(default=list, blank=True)
    status = models.TextField(default="scheduled")  # scheduled | completed | cancelled | no_show
    feedback = models.TextField(blank=True, default="")
    rating = models.IntegerField(null=True, blank=True)  # 1-5
    recommendation = models.TextField(blank=True, default="")  # strong_yes | yes | maybe | no
    decided_by = models.TextField(blank=True, default="")
    decided_at = models.DateTimeField(null=True, blank=True)
    cancel_reason = models.TextField(blank=True, default="")
    invite_sent_at = models.DateTimeField(null=True, blank=True)
    invite_log = models.ForeignKey(EmailMessageLog, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    reminder_seq = models.IntegerField(default=0)  # a new number per re-planned reminder (unique event keys)
    created_by = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "recruitment_interviews"
        ordering = ["scheduled_at", "id"]


class RecruitmentSettings(models.Model):
    """One row (pk=1), company-wide: Recruitment -> Settings -> Recruitment. `redact_pii` is not a column: redaction before
    Gemini is always on (owner decision) and the settings answer always says so."""

    require_md_requisition = models.BooleanField(default=False)
    careers_enabled = models.BooleanField(default=True)
    careers_intro = models.TextField(blank=True, default="")
    company_blurb = models.TextField(blank=True, default="")
    ack_email_enabled = models.BooleanField(default=True)
    auto_screen_on_apply = models.BooleanField(default=True)
    ai_enabled = models.BooleanField(default=True)
    ai_model = models.TextField(blank=True, default="")  # "" = the MD assistant's model (and its fallbacks)
    ai_weight = models.DecimalField(max_digits=3, decimal_places=2, default=0.6)
    daily_ai_limit = models.IntegerField(default=200)
    summary_language = models.TextField(default="en")  # en | ta
    auto_replacement_draft = models.BooleanField(default=False)
    default_interview_minutes = models.IntegerField(default=30)
    interview_reminder_hours = models.IntegerField(default=0)  # 0 = no reminder (the default)
    duplicate_window_days = models.IntegerField(default=90)
    applicant_retention_days = models.IntegerField(default=180)
    updated_by = models.TextField(blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "recruitment_settings"

    @classmethod
    def get(cls) -> "RecruitmentSettings":
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj
