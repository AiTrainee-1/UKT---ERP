# Bonus Management split into Staff and Production (owner brief 2026-12-04, api/bonus/, models/bonus.py).
#
# Additive only:
#   * bonus_settings          one row per category with the statutory bonus rules (the new rules start at the behaviour of
#                             before: minimum days shown but not enforced, leavers left out, staff count Basic, production
#                             the whole period pay, rounding to the paisa)
#   * bonus_branch_overrides  a branch's own values per category (only the fields that differ from the company's)
#   * bonus_status_changes    every Calculated / Approved / Paid change of a register row, with who and when
#   * bonuses.category        the page a register row belongs to (database default "staff" for an older backend still
#                             inserting during a rolling deploy), and bonuses.days_worked (NULL on older rows)
#
# The data step copies what Settings held before into BOTH categories, so every bonus figure is identical after the split
# until HR edits a setting: staff from bonus_percent / bonus_wage_ceiling / bonus_eligibility_ceiling, production from
# prod_bonus_percent / prod_bonus_wage_ceiling / prod_bonus_eligibility_ceiling, the one financial-year start month into
# each, and every branch override that set one of those keys. A rate outside 8.33-20% widens its category's allowed band
# so nothing stored before is refused later. Every existing register row takes its employee's category. The old
# payroll_settings columns stay where they are (nothing is dropped); nothing reads the six rate / ceiling columns any more,
# and bonus_fy_start_month remains the company financial year of the payroll reports and the MD portal.

from decimal import Decimal, InvalidOperation

import django.db.models.deletion
from django.db import migrations, models

ACT_MIN = Decimal("8.33")
ACT_MAX = Decimal("20.00")

# category -> (old payroll_settings column -> new bonus_settings field)
LEGACY = {
    "staff": {
        "bonus_percent": "percent",
        "bonus_wage_ceiling": "wage_ceiling",
        "bonus_eligibility_ceiling": "eligibility_ceiling",
        "bonus_fy_start_month": "fy_start_month",
    },
    "production": {
        "prod_bonus_percent": "percent",
        "prod_bonus_wage_ceiling": "wage_ceiling",
        "prod_bonus_eligibility_ceiling": "eligibility_ceiling",
        "bonus_fy_start_month": "fy_start_month",
    },
}
COMMON = {
    "percent": Decimal("8.33"),
    "min_percent": ACT_MIN,
    "max_percent": ACT_MAX,
    "wage_ceiling": Decimal("7000.00"),
    "eligibility_ceiling": Decimal("21000.00"),
    "min_days_worked": 30,
    "enforce_min_days": False,
    "fy_start_month": 4,
    "include_leavers": False,
    "rounding": "paise",
}
DEFAULTS = {"staff": {**COMMON, "base": "basic"}, "production": {**COMMON, "base": "gross"}}


def _number(field: str, raw):
    """A stored value as the field's type, or None when it is not a usable one (the old overlay ignored those too)."""
    try:
        if field == "fy_start_month":
            value = int(raw)
            return value if 1 <= value <= 12 else None
        value = Decimal(str(raw))
        return value if value.is_finite() else None
    except (InvalidOperation, TypeError, ValueError):
        return None


def company_values(category: str, payroll_row) -> dict:
    """The new company row of a category from the old Settings row (None = a fresh install: the defaults)."""
    values = dict(DEFAULTS[category])
    if payroll_row is not None:
        for column, field in LEGACY[category].items():
            got = _number(field, getattr(payroll_row, column, None))
            if got is not None:
                values[field] = got
    values["min_percent"] = min(ACT_MIN, values["percent"])
    values["max_percent"] = max(ACT_MAX, values["percent"])
    return values


def branch_values(category: str, overrides: dict, company: dict) -> dict:
    """A branch's own values of a category from its old override map: only the fields that differ from the company's."""
    own = {}
    for column, field in LEGACY[category].items():
        if column not in (overrides or {}):
            continue
        got = _number(field, overrides[column])
        if got is None or got == company[field]:
            continue
        own[field] = got
    if "percent" in own:
        if own["percent"] < company["min_percent"]:
            own["min_percent"] = own["percent"]
        if own["percent"] > company["max_percent"]:
            own["max_percent"] = own["percent"]
    return {k: (str(v) if isinstance(v, Decimal) else v) for k, v in own.items()}


def copy_settings(apps) -> None:
    PayrollSettings = apps.get_model("api", "PayrollSettings")
    BranchSettingsOverride = apps.get_model("api", "BranchSettingsOverride")
    BonusSettings = apps.get_model("api", "BonusSettings")
    BonusBranchOverride = apps.get_model("api", "BonusBranchOverride")

    payroll_row = PayrollSettings.objects.filter(pk=1).first()
    for category in ("staff", "production"):
        company = company_values(category, payroll_row)
        BonusSettings.objects.update_or_create(category=category, defaults={**company, "updated_by": "migration 0216"})
        for row in BranchSettingsOverride.objects.all():
            own = branch_values(category, row.overrides or {}, company)
            if own:
                BonusBranchOverride.objects.update_or_create(
                    category=category,
                    branch_id=row.branch_id,
                    defaults={"overrides": own, "updated_by": "migration 0216"},
                )


def backfill_categories(apps) -> None:
    Bonus = apps.get_model("api", "Bonus")
    Bonus.objects.filter(employee__employment_type="production").update(category="production")


def forwards(apps, schema_editor):
    copy_settings(apps)
    backfill_categories(apps)


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0215_payroll_pay_category"),
    ]

    operations = [
        migrations.CreateModel(
            name="BonusSettings",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                (
                    "category",
                    models.TextField(choices=[("staff", "Staff"), ("production", "Production")], unique=True),
                ),
                ("percent", models.DecimalField(decimal_places=2, default=Decimal("8.33"), max_digits=5)),
                ("min_percent", models.DecimalField(decimal_places=2, default=Decimal("8.33"), max_digits=5)),
                ("max_percent", models.DecimalField(decimal_places=2, default=Decimal("20.00"), max_digits=5)),
                ("wage_ceiling", models.DecimalField(decimal_places=2, default=Decimal("7000"), max_digits=10)),
                ("eligibility_ceiling", models.DecimalField(decimal_places=2, default=Decimal("21000"), max_digits=10)),
                ("min_days_worked", models.IntegerField(default=30)),
                ("enforce_min_days", models.BooleanField(default=False)),
                ("fy_start_month", models.IntegerField(default=4)),
                (
                    "base",
                    models.TextField(
                        blank=True,
                        choices=[("", "The category's default"), ("basic", "Basic"), ("gross", "Gross earned")],
                        default="",
                    ),
                ),
                ("include_leavers", models.BooleanField(default=False)),
                (
                    "rounding",
                    models.TextField(
                        choices=[
                            ("paise", "To the paisa"),
                            ("rupee", "To the nearest rupee"),
                            ("rupee_up", "Up to the rupee"),
                        ],
                        default="paise",
                    ),
                ),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("updated_by", models.TextField(blank=True, default="")),
            ],
            options={
                "db_table": "bonus_settings",
                "ordering": ["category"],
            },
        ),
        migrations.AddField(
            model_name="bonus",
            name="category",
            field=models.TextField(db_column="category", db_default="staff", default="staff"),
        ),
        migrations.AddField(
            model_name="bonus",
            name="days_worked",
            field=models.DecimalField(blank=True, db_column="days_worked", decimal_places=1, max_digits=7, null=True),
        ),
        migrations.CreateModel(
            name="BonusStatusChange",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("from_status", models.TextField()),
                ("to_status", models.TextField()),
                ("changed_by", models.TextField(blank=True, default="")),
                ("changed_at", models.DateTimeField(auto_now_add=True)),
                ("note", models.TextField(blank=True, default="")),
                (
                    "bonus",
                    models.ForeignKey(
                        db_column="bonus_id",
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="status_changes",
                        to="api.bonus",
                    ),
                ),
            ],
            options={
                "db_table": "bonus_status_changes",
                "ordering": ["changed_at", "id"],
            },
        ),
        migrations.CreateModel(
            name="BonusBranchOverride",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("category", models.TextField(choices=[("staff", "Staff"), ("production", "Production")])),
                ("overrides", models.JSONField(blank=True, default=dict)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("updated_by", models.TextField(blank=True, default="")),
                (
                    "branch",
                    models.ForeignKey(
                        db_column="branch_id",
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="+",
                        to="api.branch",
                    ),
                ),
            ],
            options={
                "db_table": "bonus_branch_overrides",
                "constraints": [
                    models.UniqueConstraint(
                        fields=("category", "branch"), name="bonus_branch_override_one_per_category"
                    )
                ],
            },
        ),
        migrations.RunPython(forwards, migrations.RunPython.noop),
    ]
