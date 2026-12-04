"""Production Payroll pages (owner 2026-12-03): the Staff Payroll restructure, per pay period of each cycle. The rules live
in production_period_workflow.py, production_period_lists.py and production_payment_batches.py.

    ProductionPeriodConfirm       Confirm: HR checked the period. Generate, regenerate, adjust, Mark as Cleared, Excess, Hold,
                                  Unhold and Add are refused until it is undone; Payroll Done (ProductionPeriodClose, the
                                  lock) needs it. One row per cycle period, company-wide.
    ProductionPaymentBatch        one Mark as Paid of a period: the payroll rows it paid, under a unique code numbered per
                                  cycle and month of the period's last day ("PPB-W-2026-11-002"). Made in the same
                                  transaction as the payment.
    ProductionPaymentBatchRow     one payroll row of a batch. The payroll is a OneToOne: a row can never be in two batches
                                  (the database refuses it), so no salary is ever in two bank files. `net` is what was
                                  paid (the row's NET at Mark as Paid).
    ProductionPaymentBankExport   one download of a batch's bank file (its history; downloading again only adds a row).
    ProductionMissedMove          a worker moved from a FINALIZED period's Hold / New Joiners / Skipped / Not Included page to
                                  the Missed Payroll page: the month's production entry (MissedPayroll, one per worker and
                                  calendar month) and the period it came from. A month entry may come from several periods
                                  (a worker held in two periods of one month): one move row each.

A link table (not a column on Payroll) holds the batch's rows: the Payroll table is not touched, the OneToOne is the
"never in two batches" guarantee, and the row keeps the NET that was paid next to it.
"""

from django.db import models
from django.utils import timezone

from ..production_cycles import CYCLE_CHOICES
from .core import Employee
from .missed_payroll import MissedPayroll
from .payroll import Payroll


class ProductionPeriodConfirm(models.Model):
    cycle = models.TextField(choices=CYCLE_CHOICES)
    period_start = models.DateField()
    period_end = models.DateField()
    confirmed_at = models.DateTimeField()
    confirmed_by = models.TextField(blank=True, default="")
    # how the period stood when it was confirmed: {"inPayroll", "netTotal", "clearedNow", ...}
    snapshot = models.JSONField(default=dict, blank=True)

    class Meta:
        db_table = "production_period_confirms"
        constraints = [
            models.UniqueConstraint(
                fields=["cycle", "period_start", "period_end"], name="uniq_production_period_confirm"
            ),
        ]

    def __str__(self) -> str:
        return f"Production {self.cycle} {self.period_start}..{self.period_end} confirmed"


class ProductionPaymentBatch(models.Model):
    """One Mark as Paid of a production pay period: the rows paid together."""

    cycle = models.TextField(choices=CYCLE_CHOICES)
    period_start = models.DateField()
    period_end = models.DateField()
    # the month and year of the period's last day: the batch's number counts within (cycle, month, year)
    month = models.PositiveSmallIntegerField()
    year = models.PositiveSmallIntegerField()
    seq = models.PositiveIntegerField()
    # "PPB-W-2026-11-002": Weekly (W) / BiWeekly (B) / Monthly (M), the month, the batch's number in it
    code = models.TextField(unique=True)
    created_at = models.DateTimeField(default=timezone.now)
    created_by = models.TextField(blank=True, default="")
    # the day HR said the money was paid
    paid_on = models.DateField(null=True, blank=True)
    employee_count = models.PositiveIntegerField(default=0)
    total_net = models.DecimalField(max_digits=14, decimal_places=2, default=0)

    class Meta:
        db_table = "production_payment_batches"
        constraints = [
            models.UniqueConstraint(fields=["cycle", "month", "year", "seq"], name="uniq_production_payment_batch_seq"),
        ]
        indexes = [
            models.Index(fields=["cycle", "period_start", "period_end"], name="prod_pay_batch_period_idx"),
        ]

    def __str__(self) -> str:
        return f"Production payment batch {self.code}"


class ProductionPaymentBatchRow(models.Model):
    batch = models.ForeignKey(ProductionPaymentBatch, on_delete=models.CASCADE, related_name="rows")
    # one batch per payroll row, ever (the database's own guarantee)
    payroll = models.OneToOneField(Payroll, on_delete=models.CASCADE, related_name="production_batch_row")
    employee = models.ForeignKey(Employee, on_delete=models.CASCADE, related_name="+")
    net = models.DecimalField(max_digits=12, decimal_places=2, default=0)

    class Meta:
        db_table = "production_payment_batch_rows"

    def __str__(self) -> str:
        return f"Payroll {self.payroll_id} in batch {self.batch_id}"


class ProductionPaymentBankExport(models.Model):
    """One download of a production payment batch's bank file."""

    batch = models.ForeignKey(ProductionPaymentBatch, on_delete=models.CASCADE, related_name="bank_exports")
    exported_at = models.DateTimeField(default=timezone.now)
    exported_by = models.TextField(blank=True, default="")
    file_name = models.TextField(blank=True, default="")
    rows = models.PositiveIntegerField(default=0)
    total = models.DecimalField(max_digits=14, decimal_places=2, default=0)

    class Meta:
        db_table = "production_payment_bank_exports"
        ordering = ["-exported_at", "-id"]

    def __str__(self) -> str:
        return f"Bank file of production batch {self.batch_id} at {self.exported_at:%Y-%m-%d %H:%M}"


class ProductionMissedMove(models.Model):
    """A worker moved to Missed Payroll from one finalized production period's page."""

    ORIGINS = ("hold", "new_joiners", "skipped", "not_included")

    entry = models.ForeignKey(MissedPayroll, on_delete=models.CASCADE, related_name="production_moves")
    cycle = models.TextField(choices=CYCLE_CHOICES)
    period_start = models.DateField()
    period_end = models.DateField()
    # the page they were moved from: hold | new_joiners | skipped | not_included
    origin = models.TextField()
    moved_at = models.DateTimeField(default=timezone.now)
    moved_by = models.TextField(blank=True, default="")

    class Meta:
        db_table = "production_missed_moves"
        constraints = [
            models.UniqueConstraint(
                fields=["entry", "cycle", "period_start", "period_end"], name="uniq_production_missed_move"
            ),
        ]
        indexes = [models.Index(fields=["cycle", "period_start", "period_end"], name="prod_missed_move_period_idx")]

    def __str__(self) -> str:
        return f"Moved {self.entry_id} from {self.cycle} {self.period_start}..{self.period_end} ({self.origin})"
