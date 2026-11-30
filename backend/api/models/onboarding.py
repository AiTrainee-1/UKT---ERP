"""Staff Onboarding Automation (Phase 2, owner 2026-11-28): a selected staff candidate from registration to "Insert into
HRMS". The rules live in api/onboarding/; these are only the tables. Built on the HR Automation engine (hr_automation.py:
queue, portal links, letters, activity), never a copy of it.

    OnboardingCandidate    one selected candidate: registration, the reserved employee code, status + stage history
    OnboardingPersonal     the candidate's personal, contact, emergency and statutory details (Aadhaar / PAN encrypted)
    OnboardingEducation / OnboardingExperience   rows the candidate enters
    OnboardingBank         bank details (account number encrypted)
    OnboardingSection      HR's verdict per portal section (personal | education | experience | bank | statutory |
                           emergency)
    OnboardingDocument     one requested document and its uploaded file; a replaced upload is kept (superseded)
    OnboardingCorrection   one correction request: the items HR sent back and the new deadline
    OnboardingEmployment   HR's employment configuration (code, unit, department, HOD, salary + split, shift ...)
    OnboardingTask         follow-ups after the insert (biometric enrolment, ID card, mobile activation)
    OnboardingSettings     one row: timelines, reporting details, document requirements, letters, OTP, languages
"""

from django.db import models
from django.db.models import Q

from .core import Branch, Department, Designation, Employee
from .leave import ShiftTemplate
from .mail import EmailMessageLog
from .recruitment import Applicant, ScreeningCandidate

CLOSED_STATUSES = ("inserted", "cancelled", "did_not_join")


def _default_documents():
    from ..onboarding.constants import default_document_requirements

    return default_document_requirements()


def _default_letters_after_verification():
    return ["offer_letter", "salary_structure", "appointment_letter", "policy_handbook", "confidentiality_agreement"]


def _default_letters_after_insert():
    return ["welcome_letter"]


def _default_languages():
    return ["en", "ta"]


class OnboardingCandidate(models.Model):
    """A selected staff candidate. `proposed_employee_code` is reserved while the candidate is open (a partial unique
    index: no two open candidates share a code; an existing Employee's code is refused by the service). Statuses and their
    order: onboarding/constants.py."""

    ref_no = models.TextField(unique=True)  # ONB-2026-0012
    first_name = models.TextField()
    last_name = models.TextField(blank=True, default="")
    email = models.TextField()
    phone = models.TextField(blank=True, default="")
    proposed_employee_code = models.TextField()
    branch = models.ForeignKey(
        Branch, null=True, blank=True, on_delete=models.SET_NULL, related_name="onboarding_candidates"
    )
    department = models.ForeignKey(
        Department, null=True, blank=True, on_delete=models.SET_NULL, related_name="onboarding_candidates"
    )
    designation = models.ForeignKey(
        Designation, null=True, blank=True, on_delete=models.SET_NULL, related_name="onboarding_candidates"
    )
    recruitment_source = models.TextField(default="other")
    source_detail = models.TextField(blank=True, default="")
    experience_type = models.TextField(default="fresher")  # fresher | experienced
    expected_joining_date = models.DateField(null=True, blank=True)
    submission_deadline = models.DateField(null=True, blank=True)
    status = models.TextField(default="registered", db_index=True)
    status_changed_at = models.DateTimeField(null=True, blank=True)
    stage_history = models.JSONField(default=list, blank=True)  # [{status, at, by}]
    overdue = models.BooleanField(default=False)
    invited_at = models.DateTimeField(null=True, blank=True)
    first_opened_at = models.DateTimeField(null=True, blank=True)
    submitted_at = models.DateTimeField(null=True, blank=True)
    verified_at = models.DateTimeField(null=True, blank=True)
    letters_issued_at = models.DateTimeField(null=True, blank=True)
    joined_at = models.DateTimeField(null=True, blank=True)
    ready_at = models.DateTimeField(null=True, blank=True)
    inserted_at = models.DateTimeField(null=True, blank=True)
    inserted_by = models.TextField(blank=True, default="")
    employee = models.ForeignKey(
        Employee, null=True, blank=True, on_delete=models.SET_NULL, related_name="onboarding_candidates"
    )
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancelled_by = models.TextField(blank=True, default="")
    cancel_reason = models.TextField(blank=True, default="")
    created_by = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    notes = models.TextField(blank=True, default="")
    language = models.TextField(default="en")  # en | ta
    applicant = models.ForeignKey(Applicant, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    screening_candidate = models.ForeignKey(
        ScreeningCandidate, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    # rejoining: an Employee with the same phone / email / Aadhaar (a warning, never a block)
    former_employee = models.ForeignKey(Employee, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    former_employee_match = models.TextField(blank=True, default="")  # phone | email | aadhaar
    # HR's document requirement overrides at registration {doc key: mandatory|optional|not_applicable}
    document_overrides = models.JSONField(default=dict, blank=True)
    # the current portal address, Fernet-encrypted (onboarding/crypto.py): every email that carries the link reads it;
    # PortalLink itself stores only the token's hash
    portal_link_enc = models.TextField(blank=True, default="")
    submission_count = models.IntegerField(default=0)
    automation_seq = models.IntegerField(default=0)  # a new number per re-planned reminder set (unique event keys)
    # Recruitment & Workforce (2026-11-30, migration 0202, additive): the hiring requirement this joiner fills (its
    # filled_count grows when the candidate is inserted: recruitment_plus/integration.py)
    requisition = models.ForeignKey(
        "HiringRequisition", null=True, blank=True, on_delete=models.SET_NULL, related_name="onboarding_candidates"
    )

    class Meta:
        db_table = "onboarding_candidates"
        ordering = ["-created_at", "-id"]
        constraints = [
            models.UniqueConstraint(
                fields=["proposed_employee_code"],
                condition=~Q(status__in=CLOSED_STATUSES),
                name="onboarding_open_code_uniq",
            ),
        ]
        indexes = [models.Index(fields=["status", "branch"], name="onboarding_status_branch")]


class OnboardingPersonal(models.Model):
    """What the candidate enters on the Personal details, Contact & address, Emergency contact and Statutory steps.
    aadhaar_number and pan_number hold Fernet ciphertext (onboarding/crypto.py), never the number itself."""

    candidate = models.OneToOneField(OnboardingCandidate, on_delete=models.CASCADE, related_name="personal")
    full_name = models.TextField(blank=True, default="")
    date_of_birth = models.DateField(null=True, blank=True)
    gender = models.TextField(blank=True, default="")
    marital_status = models.TextField(blank=True, default="")
    blood_group = models.TextField(blank=True, default="")
    father_or_spouse_name = models.TextField(blank=True, default="")
    personal_email = models.TextField(blank=True, default="")
    mobile = models.TextField(blank=True, default="")
    alternate_mobile = models.TextField(blank=True, default="")
    current_line1 = models.TextField(blank=True, default="")
    current_line2 = models.TextField(blank=True, default="")
    current_city = models.TextField(blank=True, default="")
    current_district = models.TextField(blank=True, default="")
    current_state = models.TextField(blank=True, default="")
    current_pincode = models.TextField(blank=True, default="")
    permanent_same = models.BooleanField(default=True)
    permanent_line1 = models.TextField(blank=True, default="")
    permanent_line2 = models.TextField(blank=True, default="")
    permanent_city = models.TextField(blank=True, default="")
    permanent_district = models.TextField(blank=True, default="")
    permanent_state = models.TextField(blank=True, default="")
    permanent_pincode = models.TextField(blank=True, default="")
    emergency_name = models.TextField(blank=True, default="")
    emergency_relation = models.TextField(blank=True, default="")
    emergency_phone = models.TextField(blank=True, default="")
    nationality = models.TextField(blank=True, default="Indian")
    aadhaar_number = models.TextField(blank=True, default="")  # encrypted
    pan_number = models.TextField(blank=True, default="")  # encrypted
    uan_number = models.TextField(blank=True, default="")
    esi_number = models.TextField(blank=True, default="")
    previous_pf = models.BooleanField(default=False)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "onboarding_personal"


class OnboardingEducation(models.Model):
    candidate = models.ForeignKey(OnboardingCandidate, on_delete=models.CASCADE, related_name="education")
    level = models.TextField(default="other")  # 10th | 12th | diploma | ug | pg | other
    course = models.TextField(blank=True, default="")
    institution = models.TextField(blank=True, default="")
    board_university = models.TextField(blank=True, default="")
    year_of_passing = models.IntegerField(null=True, blank=True)
    score = models.TextField(blank=True, default="")
    sort = models.IntegerField(default=0)

    class Meta:
        db_table = "onboarding_education"
        ordering = ["sort", "id"]


class OnboardingExperience(models.Model):
    candidate = models.ForeignKey(OnboardingCandidate, on_delete=models.CASCADE, related_name="experience")
    company = models.TextField(blank=True, default="")
    designation = models.TextField(blank=True, default="")
    from_date = models.DateField(null=True, blank=True)
    to_date = models.DateField(null=True, blank=True)
    last_salary = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    reason_for_leaving = models.TextField(blank=True, default="")
    sort = models.IntegerField(default=0)

    class Meta:
        db_table = "onboarding_experience"
        ordering = ["sort", "id"]


class OnboardingBank(models.Model):
    candidate = models.OneToOneField(OnboardingCandidate, on_delete=models.CASCADE, related_name="bank")
    account_holder = models.TextField(blank=True, default="")
    bank_name = models.TextField(blank=True, default="")
    branch_name = models.TextField(blank=True, default="")
    account_number = models.TextField(blank=True, default="")  # encrypted
    ifsc = models.TextField(blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "onboarding_bank"


class OnboardingSection(models.Model):
    """HR's verdict on one portal section. A verified section is locked (read-only in the portal)."""

    candidate = models.ForeignKey(OnboardingCandidate, on_delete=models.CASCADE, related_name="sections")
    key = models.TextField()  # personal | education | experience | bank | statutory | emergency
    status = models.TextField(default="not_started")  # not_started | in_progress | submitted | verified | correction
    remark = models.TextField(blank=True, default="")
    reviewed_by = models.TextField(blank=True, default="")
    reviewed_at = models.DateTimeField(null=True, blank=True)
    locked = models.BooleanField(default=False)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "onboarding_sections"
        ordering = ["id"]
        constraints = [models.UniqueConstraint(fields=["candidate", "key"], name="onboarding_section_uniq")]


class OnboardingDocument(models.Model):
    """One requested document of a candidate. The current row of a doc_type has superseded=False (one per candidate and
    type); an upload that is replaced stays as a superseded row with its file (never deleted while the candidate is
    open). Images are compressed by the storage backend on save (image_compress, document profile)."""

    candidate = models.ForeignKey(OnboardingCandidate, on_delete=models.CASCADE, related_name="documents")
    doc_type = models.TextField()
    label = models.TextField()
    help_text = models.TextField(blank=True, default="")
    requirement = models.TextField(default="mandatory")  # mandatory | optional | not_applicable
    status = models.TextField(default="missing")  # missing | uploaded | verified | correction | waived
    file = models.FileField(upload_to="onboarding_docs/%Y/%m/", max_length=255, blank=True, default="")
    original_filename = models.TextField(blank=True, default="")
    content_type = models.TextField(blank=True, default="")
    size = models.IntegerField(default=0)
    version = models.IntegerField(default=1)
    uploaded_at = models.DateTimeField(null=True, blank=True)
    remark = models.TextField(blank=True, default="")
    reviewed_by = models.TextField(blank=True, default="")
    reviewed_at = models.DateTimeField(null=True, blank=True)
    requested_extra = models.BooleanField(default=False)
    superseded = models.BooleanField(default=False)
    sort = models.IntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "onboarding_documents"
        ordering = ["sort", "id"]
        constraints = [
            models.UniqueConstraint(
                fields=["candidate", "doc_type"], condition=Q(superseded=False), name="onboarding_current_document_uniq"
            ),
        ]


class OnboardingCorrection(models.Model):
    """HR sent these items back: items = [{kind: section|document, key, label, reason}]. Only they are editable in the
    portal until the candidate resubmits (resolved_at)."""

    candidate = models.ForeignKey(OnboardingCandidate, on_delete=models.CASCADE, related_name="corrections")
    items = models.JSONField(default=list, blank=True)
    message = models.TextField(blank=True, default="")
    requested_by = models.TextField(blank=True, default="")
    requested_at = models.DateTimeField(auto_now_add=True)
    deadline = models.DateField(null=True, blank=True)
    resolved_at = models.DateTimeField(null=True, blank=True)
    email_log = models.ForeignKey(EmailMessageLog, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")

    class Meta:
        db_table = "onboarding_corrections"
        ordering = ["-requested_at", "-id"]


class OnboardingEmployment(models.Model):
    """HR's employment configuration (never the candidate's). employee_code / branch / department / designation mirror the
    candidate's registration values (one truth: the service writes both)."""

    candidate = models.OneToOneField(OnboardingCandidate, on_delete=models.CASCADE, related_name="employment")
    employee_code = models.TextField(blank=True, default="")
    branch = models.ForeignKey(Branch, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    department = models.ForeignKey(Department, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    designation = models.ForeignKey(Designation, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    reporting_manager = models.ForeignKey(Employee, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    salary_amount = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    salary_breakup = models.JSONField(null=True, blank=True)  # salary_split JSON keys -> "1234.50"
    salary_confirmed_by = models.TextField(blank=True, default="")
    salary_confirmed_at = models.DateTimeField(null=True, blank=True)
    shift = models.ForeignKey(ShiftTemplate, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    saturday_off = models.BooleanField(default=False)
    actual_joining_date = models.DateField(null=True, blank=True)
    probation_months = models.IntegerField(null=True, blank=True)
    pf_applicable = models.BooleanField(default=False)
    esi_applicable = models.BooleanField(default=False)
    notes = models.TextField(blank=True, default="")
    updated_by = models.TextField(blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "onboarding_employment"


class OnboardingTask(models.Model):
    candidate = models.ForeignKey(OnboardingCandidate, on_delete=models.CASCADE, related_name="tasks")
    key = models.TextField()  # biometric_enrolment | id_card | mobile_activation | other
    label = models.TextField()
    status = models.TextField(default="open")  # open | done
    done_by = models.TextField(blank=True, default="")
    done_at = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "onboarding_tasks"
        ordering = ["id"]


class OnboardingSettings(models.Model):
    """One row (pk=1), company-wide: Recruitment -> Settings -> Onboarding."""

    enabled = models.BooleanField(default=True)
    submission_days = models.IntegerField(default=3)
    first_reminder_hours = models.IntegerField(default=24)
    final_reminder_hours_before = models.IntegerField(default=24)
    correction_days = models.IntegerField(default=2)
    correction_reminder_hours = models.IntegerField(default=24)
    ack_reminder_hours = models.IntegerField(default=24)
    joining_reminder_days_before = models.IntegerField(default=1)
    reporting_time = models.TextField(blank=True, default="09:00 AM")
    reporting_location = models.TextField(blank=True, default="")
    hr_contact_name = models.TextField(blank=True, default="")
    hr_contact_phone = models.TextField(blank=True, default="")
    hr_contact_email = models.TextField(blank=True, default="")
    document_requirements = models.JSONField(default=_default_documents, blank=True)
    letters_after_verification = models.JSONField(default=_default_letters_after_verification, blank=True)
    letters_after_insert = models.JSONField(default=_default_letters_after_insert, blank=True)
    joining_report_on_join = models.BooleanField(default=True)
    require_otp = models.BooleanField(default=True)
    languages = models.JSONField(default=_default_languages, blank=True)
    updated_by = models.TextField(blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "onboarding_settings"

    @classmethod
    def get(cls) -> "OnboardingSettings":
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj
