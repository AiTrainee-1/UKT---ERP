"""HR -> Payroll -> Missed Payroll (owner 2026-11-23): payroll for the employees the regular Staff / Production Payroll
missed for a month, worked out and managed on a page of its own (api/missed_payroll/).

    MissedPayroll   one employee's missed payroll for one calendar month (staff: the month; production: the days of the
                    month no other payroll paid). `figures` is what the EXISTING payroll engine would write for them,
                    worked out in a transaction that is always rolled back (missed_payroll/engine.py), so the figures are
                    exactly the regular payroll's. Status: generated -> cleared (verified, figures frozen) -> done (the
                    figures are written into the month's Payroll + SalarySlip, `payroll`) -> paid.

Nothing here touches Payroll / SalarySlip until Done. A held salary or a parked new joiner already has a payroll row that
was kept out (`replaces`): Done replaces its figures and releases it into the month (owner decision 2026-11-23).

    MissedPayrollBatch       (owner 2026-12-03) one Mark as Paid: the entries paid together, under a unique code
                             ("MPB-S-2026-08-001": kind, month, number of the month). Every paid entry is in exactly one
                             batch, made in the same transaction as the payment, so nobody is ever paid (or put in a bank
                             file) twice. The bank file is made per batch only.
    MissedPayrollBankExport  one download of a batch's bank file (the export history; downloading again only adds a row).
"""

from django.db import models
from django.utils import timezone

from .core import Employee
from .payroll import Payroll


class MissedPayroll(models.Model):
    KIND_STAFF = "staff"
    KIND_PRODUCTION = "production"

    # moved (2026-12-03): a STAFF employee HR moved here from Staff Payroll -> Hold / New Joiners / Skipped / Not Included
    # after the month was finalized; nothing is worked out yet (Generate turns it into "generated")
    STATUS_MOVED = "moved"
    STATUS_GENERATED = "generated"
    STATUS_CLEARED = "cleared"
    STATUS_DONE = "done"
    STATUS_PAID = "paid"
    STATUS_CHOICES = [
        (STATUS_MOVED, "Moved"),
        (STATUS_GENERATED, "Generated"),
        (STATUS_CLEARED, "Cleared"),
        (STATUS_DONE, "Done"),
        (STATUS_PAID, "Paid"),
    ]

    employee = models.ForeignKey(
        Employee, on_delete=models.CASCADE, db_column="employee_id", related_name="missed_payrolls"
    )
    kind = models.TextField(default=KIND_STAFF)
    month = models.PositiveSmallIntegerField()
    year = models.PositiveSmallIntegerField()
    # why the regular payroll missed them when this was generated: not_generated | no_salary | on_hold | new_joiner |
    # not_cleared | inactive (missed_payroll/lists.py)
    category = models.TextField(blank=True, default="", db_default="")
    # the held / parked payroll row this one releases on Done (NULL: a new row is made)
    replaces = models.ForeignKey(
        Payroll, on_delete=models.SET_NULL, null=True, blank=True, db_column="replaces_payroll_id", related_name="+"
    )
    # the month's Payroll row written on Done
    payroll = models.ForeignKey(
        Payroll,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="payroll_id",
        related_name="missed_payroll_entries",
    )
    # {"payroll": {...}, "slip": {...}, "advanceDetails": [...], "payRanges": [...], "notes": [...]} (engine.py)
    figures = models.JSONField(default=dict)
    gross = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    deductions = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    net = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    status = models.TextField(choices=STATUS_CHOICES, default=STATUS_GENERATED, db_default=STATUS_GENERATED)
    generated_at = models.DateTimeField(auto_now_add=True)
    generated_by = models.TextField(blank=True, default="")
    regenerated_at = models.DateTimeField(null=True, blank=True)
    cleared_at = models.DateTimeField(null=True, blank=True)
    cleared_by = models.TextField(blank=True, default="")
    done_at = models.DateTimeField(null=True, blank=True)
    done_by = models.TextField(blank=True, default="")
    paid_at = models.DateTimeField(null=True, blank=True)
    paid_by = models.TextField(blank=True, default="")
    paid_on = models.DateField(null=True, blank=True)
    # Move to Missed Payroll (staff, 2026-12-03): who moved it and from which Staff Payroll page
    # (hold | new_joiners | skipped | not_included); empty for entries made before that
    moved_at = models.DateTimeField(null=True, blank=True)
    moved_by = models.TextField(blank=True, default="", db_default="")
    moved_from = models.TextField(blank=True, default="", db_default="")
    # the payment batch the entry was paid in (Mark as Paid, 2026-12-03); NULL until Paid
    batch = models.ForeignKey(
        "MissedPayrollBatch",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="batch_id",
        related_name="entries",
    )

    class Meta:
        db_table = "missed_payrolls"
        constraints = [
            models.UniqueConstraint(fields=["employee", "kind", "month", "year"], name="uniq_missed_payroll_month"),
        ]
        indexes = [models.Index(fields=["kind", "year", "month"], name="missed_payroll_month_idx")]

    def __str__(self) -> str:
        return f"Missed payroll {self.employee_id} {self.year}-{self.month:02d} ({self.status})"


class MissedPayrollBatch(models.Model):
    """One Mark as Paid on the Missed Payroll page: the entries paid together (owner 2026-12-03)."""

    kind = models.TextField(default=MissedPayroll.KIND_STAFF)
    month = models.PositiveSmallIntegerField()
    year = models.PositiveSmallIntegerField()
    # the batch's number within its kind and month (1, 2, ...): the code's last part
    seq = models.PositiveIntegerField()
    # "MPB-S-2026-08-001" (staff) / "MPB-P-2026-08-001" (production)
    code = models.TextField(unique=True)
    created_at = models.DateTimeField(default=timezone.now)
    created_by = models.TextField(blank=True, default="")
    # the day HR said the batch was paid
    paid_on = models.DateField(null=True, blank=True)
    employee_count = models.PositiveIntegerField(default=0)
    total_net = models.DecimalField(max_digits=14, decimal_places=2, default=0)

    class Meta:
        db_table = "missed_payroll_batches"
        constraints = [
            models.UniqueConstraint(fields=["kind", "month", "year", "seq"], name="uniq_missed_payroll_batch_seq"),
        ]
        indexes = [models.Index(fields=["kind", "year", "month"], name="missed_payroll_batch_month_idx")]

    def __str__(self) -> str:
        return f"Missed payroll batch {self.code}"


class MissedPayrollBankExport(models.Model):
    """One download of a payment batch's bank file (its export history)."""

    batch = models.ForeignKey(
        MissedPayrollBatch, on_delete=models.CASCADE, db_column="batch_id", related_name="bank_exports"
    )
    exported_at = models.DateTimeField(default=timezone.now)
    exported_by = models.TextField(blank=True, default="")
    file_name = models.TextField(blank=True, default="")
    rows = models.PositiveIntegerField(default=0)
    total = models.DecimalField(max_digits=14, decimal_places=2, default=0)

    class Meta:
        db_table = "missed_payroll_bank_exports"
        ordering = ["-exported_at", "-id"]

    def __str__(self) -> str:
        return f"Bank file of {self.batch_id} at {self.exported_at:%Y-%m-%d %H:%M}"
