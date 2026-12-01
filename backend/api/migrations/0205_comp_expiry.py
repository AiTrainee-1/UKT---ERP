# Compensation expiry / claim window (owner brief 2026-12-01, comp_window.py / comp_expiry.py).
"""Additive only.

compensation_config: the company-wide expiry rules (Settings -> Compensation -> `expiry`), every column with a database
default equal to the owner's rule, so an older backend still running during a rolling deploy inserts the row without naming
them: expiry_enabled (true), expiry_validity ('month'), expiry_validity_days (30), expiry_carry_enabled (true),
expiry_carry_from_day (29), expiry_carry_until_day (2), expiry_use_day_in_window (true), expiry_pending_survives (true),
expiry_types ({otAllowance, otShift, holidayWork, balance} all true), expiry_applies_from (null = everything already earned).

compensation_ledger: two nullable foreign keys naming the credit an `expired` debit removes the unused remainder of (a ledger
credit, or a legacy Alternative Day credit). Every existing row reads null. The `expired` source is a new value of the
existing free-text `source` column. No data is touched here: the daily expiry job (comp_expiry.expire_due) writes the
debits.
"""

import django.db.models.deletion
from django.db import migrations, models

import api.models.payroll


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0204_ot_claims_v2"),
    ]

    operations = [
        migrations.AddField(
            model_name="compensationconfig",
            name="expiry_enabled",
            field=models.BooleanField(db_column="expiry_enabled", db_default=True, default=True),
        ),
        migrations.AddField(
            model_name="compensationconfig",
            name="expiry_validity",
            field=models.CharField(
                choices=[("month", "Until the end of the month earned in"), ("days", "A number of days")],
                db_column="expiry_validity",
                db_default="month",
                default="month",
                max_length=8,
            ),
        ),
        migrations.AddField(
            model_name="compensationconfig",
            name="expiry_validity_days",
            field=models.IntegerField(db_column="expiry_validity_days", db_default=30, default=30),
        ),
        migrations.AddField(
            model_name="compensationconfig",
            name="expiry_carry_enabled",
            field=models.BooleanField(db_column="expiry_carry_enabled", db_default=True, default=True),
        ),
        migrations.AddField(
            model_name="compensationconfig",
            name="expiry_carry_from_day",
            field=models.IntegerField(db_column="expiry_carry_from_day", db_default=29, default=29),
        ),
        migrations.AddField(
            model_name="compensationconfig",
            name="expiry_carry_until_day",
            field=models.IntegerField(db_column="expiry_carry_until_day", db_default=2, default=2),
        ),
        migrations.AddField(
            model_name="compensationconfig",
            name="expiry_use_day_in_window",
            field=models.BooleanField(db_column="expiry_use_day_in_window", db_default=True, default=True),
        ),
        migrations.AddField(
            model_name="compensationconfig",
            name="expiry_pending_survives",
            field=models.BooleanField(db_column="expiry_pending_survives", db_default=True, default=True),
        ),
        migrations.AddField(
            model_name="compensationconfig",
            name="expiry_types",
            field=models.JSONField(
                blank=True,
                db_column="expiry_types",
                db_default={"otAllowance": True, "otShift": True, "holidayWork": True, "balance": True},
                default=api.models.payroll.default_expiry_types,
            ),
        ),
        migrations.AddField(
            model_name="compensationconfig",
            name="expiry_applies_from",
            field=models.DateField(blank=True, db_column="expiry_applies_from", null=True),
        ),
        migrations.AddField(
            model_name="compensationledger",
            name="expires_entry",
            field=models.ForeignKey(
                blank=True,
                db_column="expires_entry_id",
                null=True,
                on_delete=django.db.models.deletion.SET_NULL,
                related_name="expiries",
                to="api.compensationledger",
            ),
        ),
        migrations.AddField(
            model_name="compensationledger",
            name="expires_leave_credit",
            field=models.ForeignKey(
                blank=True,
                db_column="expires_leave_credit_id",
                null=True,
                on_delete=django.db.models.deletion.SET_NULL,
                related_name="expiries",
                to="api.compensationleavecredit",
            ),
        ),
    ]
