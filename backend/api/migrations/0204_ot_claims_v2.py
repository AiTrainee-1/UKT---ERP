# OT compensation claims v2 (owner brief 2026-11-30): a Type 1 late-in allowance and a Type 2 OT shift value are placed
# on a CHOSEN date (ot_claims.py).
"""Additive only:

* compensation_config.ot_claims_from (DateField, default and database default 2026-11-01): from this day no automatic Type 1
  allowance applies to any arrival, and Type 1 allowances / Type 2 shift values are claimed or assigned on a chosen date.
  The database default keeps an older backend still running during a rolling deploy inserting the row without naming it.
* uniq_open_ot_allowance_per_day: at most one open (pending / approved) Type 1 allowance placed on one day of one employee
  (a partial unique index; every existing row has use_date null, so nothing existing can collide).

No data is touched: stored attendance days change only when they are worked out again, and payroll is never regenerated.
"""

import datetime

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0203_early_out_half_day"),
    ]

    operations = [
        migrations.AddField(
            model_name="compensationconfig",
            name="ot_claims_from",
            field=models.DateField(
                db_column="ot_claims_from",
                db_default=datetime.date(2026, 11, 1),
                default=datetime.date(2026, 11, 1),
            ),
        ),
        migrations.AddConstraint(
            model_name="holidayworkclaim",
            constraint=models.UniqueConstraint(
                condition=models.Q(
                    ("kind", "ot_allowance"),
                    ("status__in", ["pending", "approved"]),
                    ("use_date__isnull", False),
                ),
                fields=("employee", "use_date"),
                name="uniq_open_ot_allowance_per_day",
            ),
        ),
    ]
