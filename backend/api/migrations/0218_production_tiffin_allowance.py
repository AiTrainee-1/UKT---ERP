"""Production Tiffin Allowance (owner 2026-12-05, api/production_tiffin.py).

Additive only: a per-payroll tiffin figure (0 for every existing row and every staff row) and the company's Tiffin Allowance
rule on Settings -> Production Payroll (NULL = the built-in default, the company's current rule: on, 2.00 shifts in a day,
Rs 30 a day, every pay category). No payroll figure is changed here; a draft week picks the allowance up when it is
generated again, a finalized or paid one never does.
"""

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0217_salary_revisions"),
    ]

    operations = [
        migrations.AddField(
            model_name="payroll",
            name="tiffin_allowance",
            field=models.DecimalField(
                db_column="tiffin_allowance", db_default=0, decimal_places=2, default=0, max_digits=10
            ),
        ),
        migrations.AddField(
            model_name="payrollsettings",
            name="prod_tiffin",
            field=models.JSONField(blank=True, db_column="prod_tiffin", null=True),
        ),
    ]
