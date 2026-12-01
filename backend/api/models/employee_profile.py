"""Employee Profile redesign + Documents (owner brief 2026-12-01; api/employee_profile.py, api/employee_documents.py).

Additive tables only (migration 0208): nothing the mobile app, the Employee Web App or the older HR screens read changes.

    EmployeeEducation / EmployeeExperience   the profile's own education and previous-employment rows. Until HR first
                                             edits them, the profile shows what the candidate entered in Staff Onboarding
                                             (OnboardingEducation / OnboardingExperience), which stay as submitted.
    EmployeeProfileDetail                    government ID numbers the employees table has no column for (Aadhaar and
                                             PAN encrypted)
    EmployeeProfileChange                    one saved section edit (or a document action): who, when and every field's
                                             old -> new value. Read back masked by the viewer's rights.
    EmployeeDocumentVersion                  a replaced EmployeeDocument file, kept: the row points at the SAME stored file
                                             (no copy is made); the EmployeeDocument row itself carries the current file.
    DocumentShareLink                        a time-limited link to one document (only the token's SHA-256 is stored),
                                             revocable; GET /api/shared-docs/<token> serves it.
    DocumentAccessLog                        every view, download, upload, replace, share, revoke and shared-link open.
"""

from django.db import models

from .core import Employee
from .recruitment import EmployeeDocument


class EmployeeEducation(models.Model):
    employee = models.ForeignKey(Employee, on_delete=models.CASCADE, related_name="profile_education")
    level = models.TextField(default="other")  # 10th | 12th | diploma | ug | pg | other (onboarding EDUCATION_LEVELS)
    course = models.TextField(blank=True, default="")
    institution = models.TextField(blank=True, default="")
    board_university = models.TextField(blank=True, default="")
    year_of_passing = models.IntegerField(null=True, blank=True)
    score = models.TextField(blank=True, default="")
    sort = models.IntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "employee_education"
        ordering = ["sort", "id"]


class EmployeeExperience(models.Model):
    employee = models.ForeignKey(Employee, on_delete=models.CASCADE, related_name="profile_experience")
    company = models.TextField(blank=True, default="")
    designation = models.TextField(blank=True, default="")
    from_date = models.DateField(null=True, blank=True)
    to_date = models.DateField(null=True, blank=True)
    last_salary = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    reason_for_leaving = models.TextField(blank=True, default="")
    sort = models.IntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "employee_experience"
        ordering = ["sort", "id"]


class EmployeeProfileDetail(models.Model):
    """Profile fields the employees table has no column for (one row per employee, created on the first save): the
    government ID numbers. Aadhaar and PAN are Fernet ciphertext (onboarding/crypto.py, like the candidate's own copies);
    until HR saves them here the profile shows the onboarding candidate's."""

    employee = models.OneToOneField(Employee, on_delete=models.CASCADE, related_name="profile_detail")
    aadhaar_number = models.TextField(blank=True, default="")  # encrypted
    pan_number = models.TextField(blank=True, default="")  # encrypted
    voter_id = models.TextField(blank=True, default="")
    passport_number = models.TextField(blank=True, default="")
    driving_licence = models.TextField(blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "employee_profile_details"


class EmployeeProfileChange(models.Model):
    """changes = [{field, label, old, new}] (display values). section: a profile section key (personal, bank ...) or
    "documents". audit_log_id: the Activity Logs row of the same save (AuditLog), so History never lists it twice."""

    employee = models.ForeignKey(Employee, on_delete=models.CASCADE, related_name="profile_changes")
    section = models.TextField()
    summary = models.TextField(blank=True, default="")
    changes = models.JSONField(default=list, blank=True)
    changed_by = models.TextField(blank=True, default="")
    hr_user_id = models.IntegerField(null=True, blank=True)
    audit_log_id = models.IntegerField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "employee_profile_changes"
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["employee", "created_at"], name="emp_profile_change_time")]


class EmployeeDocumentVersion(models.Model):
    """A superseded file of an EmployeeDocument. `file` names the stored file the document had before the replace (the
    same blob; nothing is copied), so the old version stays downloadable. `document` is cleared if the document is
    deleted later; doc_key ("emp-<id>") keeps the history readable."""

    employee = models.ForeignKey(Employee, on_delete=models.CASCADE, related_name="+")
    document = models.ForeignKey(
        EmployeeDocument, null=True, blank=True, on_delete=models.SET_NULL, related_name="old_versions"
    )
    doc_key = models.TextField(db_index=True)
    version = models.IntegerField()
    file = models.FileField(upload_to="employee_documents/%Y/%m/", max_length=255)
    original_filename = models.TextField(blank=True, default="")
    uploaded_by = models.TextField(blank=True, default="")
    uploaded_at = models.DateTimeField(null=True, blank=True)
    replaced_by = models.TextField(blank=True, default="")
    replaced_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "employee_document_versions"
        ordering = ["-version", "-id"]


class DocumentShareLink(models.Model):
    """A secure link to one document of one employee. The token itself is shown once (in the create response) and never
    stored: token_hash is its SHA-256. A link past expires_at or with revoked_at set answers 410."""

    employee = models.ForeignKey(Employee, on_delete=models.CASCADE, related_name="+")
    doc_key = models.TextField(db_index=True)
    title = models.TextField(blank=True, default="")
    token_hash = models.CharField(max_length=64, unique=True)
    days = models.IntegerField(default=7)
    created_by = models.TextField(blank=True, default="")
    hr_user_id = models.IntegerField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    revoked_at = models.DateTimeField(null=True, blank=True)
    revoked_by = models.TextField(blank=True, default="")
    open_count = models.IntegerField(default=0)
    last_opened_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "document_share_links"
        ordering = ["-created_at", "-id"]


class DocumentAccessLog(models.Model):
    """action: view | download | upload | replace | share | share_revoked | shared_open | shared_refused."""

    employee = models.ForeignKey(Employee, on_delete=models.CASCADE, related_name="+")
    doc_key = models.TextField()
    action = models.TextField()
    share = models.ForeignKey(DocumentShareLink, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    actor_type = models.TextField(default="hr")  # hr | public
    actor_name = models.TextField(blank=True, default="")
    hr_user_id = models.IntegerField(null=True, blank=True)
    ip = models.TextField(blank=True, default="")
    user_agent = models.TextField(blank=True, default="")
    detail = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "document_access_log"
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["employee", "doc_key", "created_at"], name="doc_access_emp_key_time")]
