"""Staff Payroll pages (owner 2026-12-03): who is in the regular monthly payroll, the month's Confirm step and the daily
automatic generation. The rules live in payroll_month_workflow.py, payroll_month_lists.py and payroll_auto_generation.py.

    StaffPayrollStanding       one staff employee's standing with the regular payroll: ADDED to it (a new joiner waits on
                               Payroll -> New Joiners until HR presses Add to Payroll) and HELD (a hold lasts until HR
                               presses Unhold: every month from `hold_from` on is held). No row = not added yet.
    PayrollMonthConfirm        Confirm: HR checked the month. Generate, regenerate, Excess, Hold and Add are refused until
                               it is undone; Finalize (PayrollMonthClose, the permanent lock) needs it.
    PayrollAutoGeneration      the one row of the Automatic Payroll Generation settings (Payroll -> Rules).
    PayrollAutoGenerationRun   one run of it (scheduled or Run now) with what it did, for the history on the Rules page.
"""

from datetime import time

from django.db import models

from .core import Employee


class StaffPayrollStanding(models.Model):
    employee = models.OneToOneField(
        Employee, on_delete=models.CASCADE, db_column="employee_id", related_name="payroll_standing"
    )
    # Add to Payroll (New Joiners): NULL = not in the regular payroll yet (the engine parks their row)
    added_at = models.DateTimeField(null=True, blank=True)
    added_by = models.TextField(blank=True, default="")
    # Hold: until Unhold. hold_from = the first day of the first held month (earlier months are not held by it).
    hold = models.BooleanField(default=False)
    hold_from = models.DateField(null=True, blank=True)
    hold_since = models.DateTimeField(null=True, blank=True)
    hold_by = models.TextField(blank=True, default="")
    hold_reason = models.TextField(blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "staff_payroll_standings"

    def __str__(self) -> str:
        return f"Payroll standing of {self.employee_id} (added={bool(self.added_at)}, hold={self.hold})"


class PayrollMonthConfirm(models.Model):
    month = models.IntegerField()
    year = models.IntegerField()
    confirmed_at = models.DateTimeField()
    confirmed_by = models.TextField(blank=True, default="")
    # how the month stood when it was confirmed: {"inPayroll", "netTotal", "clearedNow", ...}
    snapshot = models.JSONField(default=dict, blank=True)

    class Meta:
        db_table = "payroll_month_confirms"
        constraints = [models.UniqueConstraint(fields=["month", "year"], name="uniq_payroll_month_confirm")]

    def __str__(self) -> str:
        return f"Payroll {self.year}-{self.month:02d} confirmed"


class PayrollAutoGeneration(models.Model):
    """The single settings row (id 1). Ships switched OFF."""

    enabled = models.BooleanField(default=False)
    # the daily time in India (FACTORY_TZ)
    run_at = models.TimeField(default=time(23, 30))
    updated_at = models.DateTimeField(auto_now=True)
    updated_by = models.TextField(blank=True, default="")
    # the IST date of the last scheduled run (one scheduled run per day)
    last_run_date = models.DateField(null=True, blank=True)
    last_run_at = models.DateTimeField(null=True, blank=True)
    last_success_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "payroll_auto_generation"


class PayrollAutoGenerationRun(models.Model):
    TRIGGER_SCHEDULE = "schedule"
    TRIGGER_MANUAL = "manual"
    STATUS_RUNNING = "running"
    STATUS_SUCCESS = "success"
    STATUS_PARTIAL = "partial"
    STATUS_SKIPPED = "skipped"
    STATUS_FAILED = "failed"

    trigger = models.TextField(default=TRIGGER_SCHEDULE)
    status = models.TextField(default=STATUS_RUNNING)
    started_at = models.DateTimeField()
    finished_at = models.DateTimeField(null=True, blank=True)
    run_by = models.TextField(blank=True, default="")
    # one entry per month looked at: {"month", "year", "action": "generated" | "skipped", "generated", "skipped",
    # "reason", "skippedDetails": [...first few...]}
    months = models.JSONField(default=list, blank=True)
    generated = models.IntegerField(default=0)
    skipped = models.IntegerField(default=0)
    message = models.TextField(blank=True, default="")
    error = models.TextField(blank=True, default="")

    class Meta:
        db_table = "payroll_auto_generation_runs"
        indexes = [models.Index(fields=["-started_at"], name="payroll_autogen_run_started")]
