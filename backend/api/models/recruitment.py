"""Jobs, applicants, resignations, headcount, resume screening and employee documents."""

from django.db import models

from .core import Department, Employee


# ──────────────────────────────────────────────
#  Recruitment
# ──────────────────────────────────────────────

class Job(models.Model):
    title = models.TextField()
    department = models.ForeignKey(
        Department, on_delete=models.SET_NULL, null=True, blank=True,
        db_column="department_id", related_name="jobs",
    )
    description = models.TextField(null=True, blank=True)
    requirements = models.TextField(null=True, blank=True)
    salary_range = models.TextField(null=True, blank=True, db_column="salary_range")
    status = models.TextField(default="open")
    created_at = models.DateTimeField(auto_now_add=True, db_column="created_at")

    # ── Job openings (Recruitment & Workforce, 2026-11-30, api/recruitment_plus/; migration 0202). Additive: /api/jobs and
    # every older reader keep working. `status` gains draft | paused | closed | filled; a PUBLISHED opening is stored as
    # the old "open" (so the HR dashboard, the MD portal and the Report Center keep counting it) and the new API answers
    # "published" for it. New NOT NULL columns carry a database default, so a server still on the old code can insert.
    requisition = models.ForeignKey(
        "HiringRequisition", null=True, blank=True, on_delete=models.SET_NULL, related_name="openings"
    )
    ref_no = models.TextField(null=True, blank=True, unique=True)  # JOB-2026-0001
    branch = models.ForeignKey(
        "Branch", null=True, blank=True, on_delete=models.SET_NULL, related_name="job_openings"
    )
    designation = models.ForeignKey(
        "Designation", null=True, blank=True, on_delete=models.SET_NULL, related_name="job_openings"
    )
    employment_type = models.TextField(default="staff", db_default="staff")  # staff | production
    openings = models.IntegerField(default=1, db_default=1)
    location = models.TextField(blank=True, default="", db_default="")
    experience_min = models.DecimalField(max_digits=4, decimal_places=1, null=True, blank=True)
    experience_max = models.DecimalField(max_digits=4, decimal_places=1, null=True, blank=True)
    salary_min = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    salary_max = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    show_salary = models.BooleanField(default=False, db_default=False)
    skills = models.JSONField(default=list, blank=True, null=True)
    qualification = models.TextField(blank=True, default="", db_default="")
    employment_terms = models.TextField(blank=True, default="", db_default="")
    closing_date = models.DateField(null=True, blank=True)
    published_at = models.DateTimeField(null=True, blank=True)
    closed_at = models.DateTimeField(null=True, blank=True)
    slug = models.TextField(null=True, blank=True, unique=True)  # the careers page address part
    channels = models.JSONField(default=list, blank=True, null=True)  # careers, naukri, indeed ... (tracking only)
    rule_set = models.ForeignKey(
        "HiringRuleSet", null=True, blank=True, on_delete=models.SET_NULL, related_name="job_openings"
    )
    views = models.IntegerField(default=0, db_default=0)
    created_by = models.TextField(blank=True, default="", db_default="")
    updated_at = models.DateTimeField(auto_now=True, null=True)

    class Meta:
        db_table = "jobs"


class Applicant(models.Model):
    job = models.ForeignKey(Job, on_delete=models.CASCADE, db_column="job_id", related_name="applicants")
    name = models.TextField()
    email = models.TextField()
    phone = models.TextField()
    cover_letter = models.TextField(null=True, blank=True, db_column="cover_letter")
    experience = models.TextField(null=True, blank=True)
    status = models.TextField(default="applied")
    interview_date = models.TextField(null=True, blank=True, db_column="interview_date")
    notes = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_column="created_at")

    # ── Applicants (Recruitment & Workforce, 2026-11-30, api/recruitment_plus/; migration 0202). Additive: `status` keeps
    # its old values (applied | attended | selected | rejected) for the Interviews page and every report, kept in step
    # with the new `stage`. The resume is served only through the authenticated HR view. Salary figures (current /
    # expected CTC) only reach a login that may see salaries.
    ref_no = models.TextField(null=True, blank=True, unique=True)  # APP-2026-0001
    resume = models.FileField(
        upload_to="applicant_resumes/%Y/%m/", max_length=255, blank=True, default="", db_default=""
    )
    resume_name = models.TextField(blank=True, default="", db_default="")
    resume_text = models.TextField(blank=True, default="", db_default="")
    resume_purged_at = models.DateTimeField(null=True, blank=True)
    source = models.TextField(default="other", db_default="other")
    referred_by = models.TextField(blank=True, default="", db_default="")
    city = models.TextField(blank=True, default="", db_default="")
    current_company = models.TextField(blank=True, default="", db_default="")
    current_designation = models.TextField(blank=True, default="", db_default="")
    experience_years = models.DecimalField(max_digits=4, decimal_places=1, null=True, blank=True)
    current_ctc = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    expected_ctc = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    notice_days = models.IntegerField(null=True, blank=True)
    stage = models.TextField(default="applied", db_default="applied", db_index=True)
    stage_changed_at = models.DateTimeField(null=True, blank=True)
    stage_history = models.JSONField(default=list, blank=True, null=True)  # [{stage, at, by, reason}]
    rating = models.IntegerField(null=True, blank=True)  # 1-5
    tags = models.JSONField(default=list, blank=True, null=True)
    owner = models.TextField(blank=True, default="", db_default="")
    rejected_reason = models.TextField(blank=True, default="", db_default="")
    consent_at = models.DateTimeField(null=True, blank=True)
    duplicate_of = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.SET_NULL, related_name="duplicates"
    )
    onboarding_candidate = models.ForeignKey(
        "OnboardingCandidate", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    filled_counted_at = models.DateTimeField(null=True, blank=True)  # counted once into its requisition's filled_count
    # screening (recruitment_plus/screening_ai.py): match_score is the final score (Gemini blended with the local score,
    # or the local score alone); ai_score is Gemini's own
    match_score = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    local_score = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    score_breakdown = models.JSONField(null=True, blank=True)
    extracted = models.JSONField(null=True, blank=True)
    ai_score = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    ai_summary = models.TextField(blank=True, default="", db_default="")
    ai_strengths = models.JSONField(default=list, blank=True, null=True)
    ai_gaps = models.JSONField(default=list, blank=True, null=True)
    ai_recommendation = models.TextField(blank=True, default="", db_default="")
    engine = models.TextField(blank=True, default="", db_default="")  # gemini | local
    ai_model = models.TextField(blank=True, default="", db_default="")
    ai_note = models.TextField(blank=True, default="", db_default="")  # why the local engine scored it alone
    ai_redacted = models.BooleanField(default=False, db_default=False)
    screened_at = models.DateTimeField(null=True, blank=True)
    screened_with_ai_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True, null=True)

    class Meta:
        db_table = "applicants"


# ──────────────────────────────────────────────
#  Resignation Requests
# ──────────────────────────────────────────────

class ResignationRequest(models.Model):
    # Status flow: pending → dept_approved → approved
    #              pending → rejected (by dept head)
    #              dept_approved → rejected (by HR)
    STATUS_PENDING = "pending"
    STATUS_DEPT_APPROVED = "dept_approved"
    STATUS_APPROVED = "approved"
    STATUS_REJECTED = "rejected"

    employee = models.ForeignKey(
        Employee, on_delete=models.CASCADE, db_column="employee_id",
        related_name="resignation_requests",
    )
    reason = models.TextField(null=True, blank=True)
    last_working_date = models.DateField(null=True, blank=True, db_column="last_working_date")
    survey_q1_answer = models.TextField(null=True, blank=True, db_column="survey_q1_answer")
    survey_q2_answer = models.TextField(null=True, blank=True, db_column="survey_q2_answer")
    survey_q3_answer = models.TextField(null=True, blank=True, db_column="survey_q3_answer")
    status = models.TextField(default=STATUS_PENDING)
    # Dept head stage
    dept_head = models.ForeignKey(
        Employee, on_delete=models.SET_NULL, null=True, blank=True,
        db_column="dept_head_id", related_name="resignation_reviews",
    )
    dept_head_status = models.TextField(null=True, blank=True, db_column="dept_head_status")
    dept_head_comment = models.TextField(null=True, blank=True, db_column="dept_head_comment")
    dept_head_approved_at = models.DateTimeField(null=True, blank=True, db_column="dept_head_approved_at")
    # HR stage
    hr_comment = models.TextField(null=True, blank=True, db_column="hr_comment")
    approved_by = models.TextField(null=True, blank=True, db_column="approved_by")
    approved_at = models.DateTimeField(null=True, blank=True, db_column="approved_at")
    # Track which stage rejected
    rejected_by = models.TextField(null=True, blank=True, db_column="rejected_by")
    # Who has approved this request so far under the approval pipeline (approval_workflow.py): a list of
    # {"role": "hod"|"hr", "decision", "by", "at", "comment", "skipped"}. Null on requests made before it existed;
    # approval_workflow.trail_of() derives it from the older per-role stamps then.
    approval_trail = models.JSONField(null=True, blank=True, db_column="approval_trail")
    created_at = models.DateTimeField(auto_now_add=True, db_column="created_at")

    # ── Staff Offboarding (2026-11-28, api/offboarding/; migration 0199). Additive: every field above keeps its meaning
    # for the mobile app, the Employee Web App, the HOD screens and the Requests hub (`status` stays pending /
    # dept_approved / approved / rejected); `offboarding_stage` follows the whole exit (offboarding/constants.py).
    # New NOT NULL columns carry a database default, so a server still on the old code can keep inserting rows.
    ref_no = models.TextField(null=True, blank=True, unique=True)  # RES-2026-0012 (refs.next_ref("RES-2026"))
    source = models.TextField(default="employee", db_default="employee")  # employee | hr_offline
    submitted_on = models.DateField(null=True, blank=True)  # the resignation date (an offline letter's own date)
    evidence = models.FileField(
        upload_to="resignation_evidence/%Y/%m/", max_length=255, blank=True, default="", db_default=""
    )
    evidence_name = models.TextField(blank=True, default="", db_default="")
    registered_by = models.TextField(blank=True, default="", db_default="")  # HR, for an offline resignation
    hr_remarks = models.TextField(blank=True, default="", db_default="")
    requested_lwd = models.DateField(null=True, blank=True)  # what the employee asked for (kept as asked)
    notice_days = models.IntegerField(null=True, blank=True)
    notice_basis = models.TextField(default="calendar", db_default="calendar")  # calendar | working
    computed_lwd = models.DateField(null=True, blank=True)  # submitted_on + the notice period
    confirmed_lwd = models.DateField(null=True, blank=True)  # set at acceptance; changed with a reason (lwd_history)
    lwd_history = models.JSONField(null=True, blank=True)  # [{from, to, reason, kind, by, at}]
    offboarding_stage = models.TextField(default="submitted", db_default="submitted", db_index=True)
    stage_changed_at = models.DateTimeField(null=True, blank=True)
    stage_history = models.JSONField(null=True, blank=True)  # [{stage, at, by}]
    md_status = models.TextField(blank=True, default="", db_default="")  # "" | pending | approved | rejected
    md_by = models.TextField(blank=True, default="", db_default="")
    md_at = models.DateTimeField(null=True, blank=True)
    md_comment = models.TextField(blank=True, default="", db_default="")
    early_release = models.BooleanField(default=False, db_default=False)
    early_release_reason = models.TextField(blank=True, default="", db_default="")
    early_release_approved_by = models.TextField(blank=True, default="", db_default="")
    early_release_at = models.DateTimeField(null=True, blank=True)
    notice_waiver = models.BooleanField(default=False, db_default=False)
    notice_waiver_reason = models.TextField(blank=True, default="", db_default="")
    notice_waiver_approved_by = models.TextField(blank=True, default="", db_default="")
    notice_waiver_at = models.DateTimeField(null=True, blank=True)
    withdrawal_requested_at = models.DateTimeField(null=True, blank=True)
    withdrawal_reason = models.TextField(blank=True, default="", db_default="")
    withdrawal_requested_by = models.TextField(blank=True, default="", db_default="")
    withdrawal_comment = models.TextField(blank=True, default="", db_default="")  # HR's answer to the request
    withdrawn_at = models.DateTimeField(null=True, blank=True)
    withdrawn_by = models.TextField(blank=True, default="", db_default="")
    accepted_at = models.DateTimeField(null=True, blank=True)
    accepted_by = models.TextField(blank=True, default="", db_default="")
    separated_at = models.DateTimeField(null=True, blank=True)
    separated_by = models.TextField(blank=True, default="", db_default="")
    separation_effective_date = models.DateField(null=True, blank=True)
    # what HR confirmed for Confirm Employee Separation: {attendanceReviewed: {by, at}, clearanceNote, waivers, ...}
    separation_checks = models.JSONField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    completed_by = models.TextField(blank=True, default="", db_default="")
    personal_email = models.TextField(blank=True, default="", db_default="")  # verified through the exit portal
    personal_phone = models.TextField(blank=True, default="", db_default="")
    personal_email_verified_at = models.DateTimeField(null=True, blank=True)
    # a code sent to a new personal email from the exit portal: {email, codeHash, expiresAt, sentAt, attempts}
    contact_verification = models.JSONField(null=True, blank=True)
    portal_link_enc = models.TextField(blank=True, default="", db_default="")  # the exit portal address (Fernet)
    automation_seq = models.IntegerField(default=0, db_default=0)  # a new number per re-planned reminder set
    updated_at = models.DateTimeField(auto_now=True, null=True)

    class Meta:
        db_table = "resignation_requests"


# ──────────────────────────────────────────────
#  Department Headcount (Required Staffing)
# ──────────────────────────────────────────────

class DepartmentHeadcount(models.Model):
    department = models.OneToOneField(
        Department, on_delete=models.CASCADE, db_column="department_id",
        related_name="headcount",
    )
    required_count = models.IntegerField(default=0, db_column="required_count")
    notes = models.TextField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True, db_column="updated_at")

    class Meta:
        db_table = "department_headcounts"


# ──────────────────────────────────────────────
#  Resume Screening (ATS)
# ──────────────────────────────────────────────

class HiringRuleSet(models.Model):
    """
    Department-scoped hiring criteria used to score uploaded resumes.
    Multiple rule sets can exist per department (e.g. different roles within
    the same department) -HR picks one explicitly at screening time.
    """
    name = models.TextField()
    department = models.ForeignKey(
        Department, on_delete=models.CASCADE, db_column="department_id",
        related_name="hiring_rule_sets",
    )
    required_skills = models.JSONField(default=list, blank=True, db_column="required_skills")
    soft_skills = models.JSONField(default=list, blank=True, db_column="soft_skills")
    education_qualification = models.TextField(null=True, blank=True, db_column="education_qualification")
    min_experience_years = models.DecimalField(
        max_digits=4, decimal_places=1, default=0, db_column="min_experience_years",
    )
    preferred_city = models.TextField(null=True, blank=True, db_column="preferred_city")
    other_requirements = models.TextField(null=True, blank=True, db_column="other_requirements")
    is_active = models.BooleanField(default=True, db_column="is_active")
    created_at = models.DateTimeField(auto_now_add=True, db_column="created_at")
    updated_at = models.DateTimeField(auto_now=True, db_column="updated_at")

    class Meta:
        db_table = "hiring_rule_sets"


class ScreeningCandidate(models.Model):
    """
    One uploaded resume, its ML-extracted fields, its score against the
    HiringRuleSet it was screened with, and its place in the
    shortlist -> selected/rejected pipeline.
    """
    # rule_set is PROTECTed: a candidate row must survive rule-set edits or
    # deactivation for audit purposes -deleting a rule set with candidates
    # attached is blocked at the view layer instead.
    rule_set = models.ForeignKey(
        HiringRuleSet, on_delete=models.PROTECT, db_column="rule_set_id",
        related_name="candidates",
    )
    # Denormalized copy of rule_set.department at screening time, so
    # historical records stay meaningful even if the rule set's department
    # is later changed.
    department = models.ForeignKey(
        Department, on_delete=models.SET_NULL, null=True, blank=True,
        db_column="department_id", related_name="screening_candidates",
    )
    resume_file = models.FileField(upload_to="resumes/%Y/%m/", db_column="resume_file")
    original_filename = models.TextField(db_column="original_filename")
    source = models.TextField(default="single", db_column="source")  # "single" | "bulk"

    # Extracted fields
    candidate_name = models.TextField(null=True, blank=True, db_column="candidate_name")
    email = models.TextField(null=True, blank=True, db_column="email")
    phone = models.TextField(null=True, blank=True, db_column="phone")
    city = models.TextField(null=True, blank=True, db_column="city")
    extracted_skills = models.JSONField(default=list, blank=True, db_column="extracted_skills")
    extracted_soft_skills = models.JSONField(default=list, blank=True, db_column="extracted_soft_skills")
    extracted_experience_years = models.DecimalField(
        max_digits=4, decimal_places=1, null=True, blank=True, db_column="extracted_experience_years",
    )
    extracted_education = models.TextField(null=True, blank=True, db_column="extracted_education")
    raw_text_excerpt = models.TextField(null=True, blank=True, db_column="raw_text_excerpt")

    # Scoring
    match_score = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True, db_column="match_score",
    )
    score_breakdown = models.JSONField(null=True, blank=True, db_column="score_breakdown")
    rank_in_batch = models.IntegerField(null=True, blank=True, db_column="rank_in_batch")

    # Pipeline status: uploaded -> screened -> shortlisted/not_shortlisted
    #                  -> selected -> rejected  (shortlisted -> rejected direct too)
    status = models.TextField(default="uploaded", db_column="status")

    screened_at = models.DateTimeField(null=True, blank=True, db_column="screened_at")
    interview_invited_at = models.DateTimeField(null=True, blank=True, db_column="interview_invited_at")
    interview_datetime = models.DateTimeField(null=True, blank=True, db_column="interview_datetime")
    rejection_emailed_at = models.DateTimeField(null=True, blank=True, db_column="rejection_emailed_at")
    notes = models.TextField(null=True, blank=True, db_column="notes")

    created_at = models.DateTimeField(auto_now_add=True, db_column="created_at")
    updated_at = models.DateTimeField(auto_now=True, db_column="updated_at")

    # ── Smarter screening (Recruitment & Workforce, 2026-11-30, recruitment_plus/screening_ai.py; migration 0202). Additive:
    # match_score stays THE score (now Gemini blended with the local score when Gemini answered, else the local score
    # alone) and score_breakdown the local breakdown (+ "ai" / "blend" parts); these hold what Gemini said and why the
    # local engine scored a resume alone (ai_note).
    local_score = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    ai_score = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    ai_summary = models.TextField(blank=True, default="", db_default="")
    ai_strengths = models.JSONField(default=list, blank=True, null=True)
    ai_gaps = models.JSONField(default=list, blank=True, null=True)
    ai_recommendation = models.TextField(blank=True, default="", db_default="")
    engine = models.TextField(blank=True, default="", db_default="")  # gemini | local
    ai_model = models.TextField(blank=True, default="", db_default="")
    ai_note = models.TextField(blank=True, default="", db_default="")
    ai_redacted = models.BooleanField(default=False, db_default=False)
    screened_with_ai_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "screening_candidates"


# ──────────────────────────────────────────────
#  Employee Documents
# ──────────────────────────────────────────────

class EmployeeDocument(models.Model):
    """
    One uploaded file (image or PDF) attached to an employee -PAN/Aadhaar/
    educational certs/etc., plus scanned copies of Offer/Experience/
    Resignation/Staff letters. Distinct from the on-demand PDF *generators*
    in company_documents_views.py (those synthesize a letter from Employee
    data; this stores whatever HR actually uploads). Multiple files per
    category are allowed (e.g. several educational certificates) -no
    "replace" semantics, HR deletes individually.
    """
    CATEGORY_PAN = "pan_card"
    CATEGORY_AADHAAR = "aadhaar_card"
    CATEGORY_EDUCATION = "educational_certificate"
    CATEGORY_VOTER_BIRTH = "voter_id_or_birth_certificate"
    CATEGORY_BANK_PASSBOOK = "bank_passbook"
    CATEGORY_OFFER_LETTER = "offer_letter"
    CATEGORY_EXPERIENCE_LETTER = "experience_letter"
    CATEGORY_RESIGNATION_LETTER = "resignation_letter"
    CATEGORY_STAFF_LETTER = "staff_letter"
    CATEGORY_PRODUCTION_DOCS = "production_employee_documents"
    CATEGORY_CHOICES = [
        (CATEGORY_PAN, "PAN Card"),
        (CATEGORY_AADHAAR, "Aadhaar Card"),
        (CATEGORY_EDUCATION, "Educational Certificates"),
        (CATEGORY_VOTER_BIRTH, "Voter ID or Birth Certificate"),
        (CATEGORY_BANK_PASSBOOK, "Bank Passbook"),
        (CATEGORY_OFFER_LETTER, "Offer Letter"),
        (CATEGORY_EXPERIENCE_LETTER, "Experience Letter"),
        (CATEGORY_RESIGNATION_LETTER, "Resignation Letter"),
        (CATEGORY_STAFF_LETTER, "Staff Letter"),
        (CATEGORY_PRODUCTION_DOCS, "Production Employee Documents"),
    ]

    employee = models.ForeignKey(
        Employee, on_delete=models.CASCADE, db_column="employee_id", related_name="documents",
    )
    category = models.TextField(choices=CATEGORY_CHOICES, db_column="category")
    file = models.FileField(upload_to="employee_documents/%Y/%m/", db_column="file")
    original_filename = models.TextField(db_column="original_filename")
    uploaded_by = models.TextField(null=True, blank=True, db_column="uploaded_by")
    uploaded_at = models.DateTimeField(auto_now_add=True, db_column="uploaded_at")

    class Meta:
        db_table = "employee_documents"
        ordering = ["-uploaded_at"]
