"""Promotion & Increment (owner 2026-12-04): every salary change after an employee is created is a REQUEST its approver
decides through a secure link (staff: the employee's Department Head; production: the Factory Manager), and only an
approved request changes the salary, from the pay period holding its effective date. See api/salary_revision/ for the
rules; these are only the tables.
"""

from django.db import models

from .core import Department, Designation, Employee
from .payroll import Promotion, SalaryIncrement


class SalaryRevisionSettings(models.Model):
    """One row (pk 1): who approves production salary changes, and how long an approval link works."""

    factory_manager = models.ForeignKey(
        Employee, on_delete=models.SET_NULL, null=True, blank=True, related_name="+", db_column="factory_manager_id"
    )
    link_days = models.IntegerField(default=7, db_default=7)
    updated_by = models.TextField(blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "salary_revision_settings"

    @classmethod
    def get(cls) -> "SalaryRevisionSettings":
        row, _ = cls.objects.get_or_create(pk=1)
        return row


class SalaryRevision(models.Model):
    """One salary change request of one employee: an increment, a promotion with a salary change, or a correction.

    Amounts: staff = the monthly salary (Employee.salary_amount) with its 50% + 50% split (salary_split.py); production =
    the rate per shift (Employee.salary_per_shift) with its descriptive split (salary_revision/production_split.py). Both
    splits are stored as the same eight camelCase keys. The previous figures are a snapshot taken when the request was
    raised; the approved history (approved + applied rows) is what payroll reads (salary_revision/history.py)."""

    KIND_STAFF = "staff"
    KIND_PRODUCTION = "production"
    KINDS = [(KIND_STAFF, "Staff"), (KIND_PRODUCTION, "Production")]

    TYPE_INCREMENT = "increment"
    TYPE_PROMOTION = "promotion"
    TYPE_CORRECTION = "correction"
    TYPES = [(TYPE_INCREMENT, "Increment"), (TYPE_PROMOTION, "Promotion"), (TYPE_CORRECTION, "Salary correction")]

    STATUS_DRAFT = "draft"
    STATUS_PENDING = "pending"
    STATUS_APPROVED = "approved"  # approved, the effective date not reached yet: applied by the daily job
    STATUS_REJECTED = "rejected"
    STATUS_APPLIED = "applied"
    STATUS_CANCELLED = "cancelled"
    STATUSES = [
        (STATUS_DRAFT, "Draft"),
        (STATUS_PENDING, "Waiting for approval"),
        (STATUS_APPROVED, "Approved"),
        (STATUS_REJECTED, "Rejected"),
        (STATUS_APPLIED, "Applied"),
        (STATUS_CANCELLED, "Cancelled"),
    ]
    OPEN_STATUSES = (STATUS_DRAFT, STATUS_PENDING, STATUS_APPROVED)
    # what payroll follows: an approved change counts for its period even before the daily job writes it on the profile
    IN_FORCE_STATUSES = (STATUS_APPROVED, STATUS_APPLIED)

    ROLE_HOD = "hod"
    ROLE_FACTORY_MANAGER = "factory_manager"

    employee = models.ForeignKey(Employee, on_delete=models.CASCADE, related_name="salary_revisions")
    kind = models.TextField(choices=KINDS)
    revision_type = models.TextField(choices=TYPES, default=TYPE_INCREMENT)
    status = models.TextField(choices=STATUSES, default=STATUS_DRAFT, db_index=True)
    previous_amount = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    new_amount = models.DecimalField(max_digits=10, decimal_places=2)
    previous_split = models.JSONField(null=True, blank=True)
    new_split = models.JSONField(null=True, blank=True)
    effective_date = models.DateField()
    reason = models.TextField(default="", blank=True)
    # a promotion: the designation / department before and after (applied with the salary)
    previous_department = models.ForeignKey(
        Department, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    previous_designation = models.ForeignKey(
        Designation, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    new_department = models.ForeignKey(Department, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    new_designation = models.ForeignKey(Designation, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    # the approver the link went to (snapshot; the name stays readable if the employee is removed)
    approver = models.ForeignKey(Employee, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    approver_role = models.TextField(blank=True, default="")
    approver_name = models.TextField(blank=True, default="")
    requested_by = models.TextField(blank=True, default="")
    requested_by_id = models.IntegerField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    submitted_at = models.DateTimeField(null=True, blank=True)
    decided_at = models.DateTimeField(null=True, blank=True)
    decided_by = models.TextField(blank=True, default="")
    decision_note = models.TextField(blank=True, default="")
    applied_at = models.DateTimeField(null=True, blank=True)
    applied_by = models.TextField(blank=True, default="")
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancelled_by = models.TextField(blank=True, default="")
    cancel_reason = models.TextField(blank=True, default="")
    # the ledger rows written when the change was applied (the hub's history, the reports, the profile timeline)
    increment = models.OneToOneField(
        SalaryIncrement, on_delete=models.SET_NULL, null=True, blank=True, related_name="revision"
    )
    promotion = models.OneToOneField(
        Promotion, on_delete=models.SET_NULL, null=True, blank=True, related_name="salary_revision"
    )
    # every step: [{"at", "action", "by", "note"}]
    trail = models.JSONField(default=list, blank=True)

    class Meta:
        db_table = "salary_revisions"
        ordering = ["-created_at", "-id"]
        constraints = [
            # one open request (draft, waiting, approved-not-applied) per employee
            models.UniqueConstraint(
                fields=["employee"],
                condition=models.Q(status__in=("draft", "pending", "approved")),
                name="uniq_open_salary_revision",
            )
        ]
        indexes = [models.Index(fields=["employee", "kind", "status", "effective_date"], name="salary_rev_lookup")]


class SalaryApprovalLink(models.Model):
    """The secure approval link e-mailed / sent by WhatsApp to the approver: opens the public approval page without an HRMS
    login. Only a SHA-256 of the token is stored; it expires, a resend revokes the older ones, and it works ONCE (used_at
    is stamped by the decision)."""

    revision = models.ForeignKey(SalaryRevision, on_delete=models.CASCADE, related_name="links")
    token_hash = models.CharField(max_length=64, unique=True)
    approver = models.ForeignKey(Employee, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    # {"email": {"status", "to", "detail", "logId"}, "whatsapp": {...}}
    channels = models.JSONField(default=dict, blank=True)
    created_by = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    revoked_at = models.DateTimeField(null=True, blank=True)
    first_opened_at = models.DateTimeField(null=True, blank=True)
    last_opened_at = models.DateTimeField(null=True, blank=True)
    open_count = models.IntegerField(default=0)
    used_at = models.DateTimeField(null=True, blank=True)
    decision = models.TextField(blank=True, default="")

    class Meta:
        db_table = "salary_approval_links"
        ordering = ["-created_at", "-id"]
