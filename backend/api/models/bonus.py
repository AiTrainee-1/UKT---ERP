"""Bonus Management, split into Staff and Production (owner brief 2026-12-04, api/bonus/).

    BonusSettings          one row per category ("staff", "production"): the company's statutory bonus rules for that
                           kind of employee. Staff and production never share a value, so changing one never moves the
                           other's figures.
    BonusBranchOverride    one branch's own values for one category, only the fields it changed ({field: value}); every
                           other field keeps following the company row (the way BranchSettingsOverride always worked).
    BonusStatusChange      every Calculated / Approved / Paid change of a register row: who, when, from, to and a note.

Migration 0216 copied the old Settings values into BOTH categories (staff from bonus_*, production from prod_bonus_*, the
financial-year start month into each, and every branch override that set one), so every figure is identical after the
split until HR edits something. The new rules start at today's behaviour: minimum days are shown but not enforced,
leavers are left out, staff count the payslip's Basic, production the whole period pay, rounding to the paisa.
"""

from decimal import Decimal

from django.db import models

from .core import Branch
from .payroll import Bonus


class BonusSettings(models.Model):
    CATEGORY_STAFF = "staff"
    CATEGORY_PRODUCTION = "production"
    CATEGORIES = [(CATEGORY_STAFF, "Staff"), (CATEGORY_PRODUCTION, "Production")]

    # What a payslip contributes to the bonus wage. Staff: "basic" = the payslip's Basic (always), "gross" = its earned
    # gross. Production: "gross" = the period's whole earned pay (always; the engine stores it in the slip's Basic),
    # "basic" = the Basic share of it, from the worker's rate split (Basic of the rate per shift), else the whole pay.
    # "" = the category's own default (staff "basic", production "gross"), so a row made with the model defaults keeps
    # what each category always did.
    BASE_DEFAULT = ""
    BASE_BASIC = "basic"
    BASE_GROSS = "gross"
    BASES = [(BASE_DEFAULT, "The category's default"), (BASE_BASIC, "Basic"), (BASE_GROSS, "Gross earned")]

    ROUND_PAISE = "paise"
    ROUND_RUPEE = "rupee"
    ROUND_RUPEE_UP = "rupee_up"
    ROUNDINGS = [
        (ROUND_PAISE, "To the paisa"),
        (ROUND_RUPEE, "To the nearest rupee"),
        (ROUND_RUPEE_UP, "Up to the rupee"),
    ]

    category = models.TextField(choices=CATEGORIES, unique=True)
    percent = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal("8.33"))
    # The band the rate must stay in (the Payment of Bonus Act: 8.33% to 20%). An establishment the Act does not cover
    # widens it on purpose.
    min_percent = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal("8.33"))
    max_percent = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal("20.00"))
    wage_ceiling = models.DecimalField(max_digits=10, decimal_places=2, default=Decimal("7000"))
    eligibility_ceiling = models.DecimalField(max_digits=10, decimal_places=2, default=Decimal("21000"))
    min_days_worked = models.IntegerField(default=30)
    # Off = the minimum is shown on every row but nobody is left out for it (the behaviour before 2026-12-04).
    enforce_min_days = models.BooleanField(default=False)
    fy_start_month = models.IntegerField(default=4)
    base = models.TextField(choices=BASES, default=BASE_DEFAULT, blank=True)
    include_leavers = models.BooleanField(default=False)
    rounding = models.TextField(choices=ROUNDINGS, default=ROUND_PAISE)
    updated_at = models.DateTimeField(auto_now=True)
    updated_by = models.TextField(blank=True, default="")

    class Meta:
        db_table = "bonus_settings"
        ordering = ["category"]

    def __str__(self) -> str:
        return f"Bonus settings ({self.category})"


class BonusBranchOverride(models.Model):
    category = models.TextField(choices=BonusSettings.CATEGORIES)
    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, db_column="branch_id", related_name="+")
    overrides = models.JSONField(default=dict, blank=True)
    updated_at = models.DateTimeField(auto_now=True)
    updated_by = models.TextField(blank=True, default="")

    class Meta:
        db_table = "bonus_branch_overrides"
        constraints = [
            models.UniqueConstraint(fields=["category", "branch"], name="bonus_branch_override_one_per_category"),
        ]

    def __str__(self) -> str:
        return f"Bonus settings ({self.category}) of branch {self.branch_id}"


class BonusStatusChange(models.Model):
    """One status change of a bonus register row (Calculated -> Approved -> Paid, or back). Never edited or deleted."""

    bonus = models.ForeignKey(Bonus, on_delete=models.CASCADE, db_column="bonus_id", related_name="status_changes")
    from_status = models.TextField()
    to_status = models.TextField()
    changed_by = models.TextField(blank=True, default="")
    changed_at = models.DateTimeField(auto_now_add=True)
    note = models.TextField(blank=True, default="")

    class Meta:
        db_table = "bonus_status_changes"
        ordering = ["changed_at", "id"]
