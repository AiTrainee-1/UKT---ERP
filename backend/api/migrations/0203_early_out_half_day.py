# Early exit = Half Day (owner 2026-11-30): a staff day whose last punch is before 16:30 (and before the shift end) is a
# Half Day (0.50 shift) instead of a Penalty Early Out (0.75); a later early exit keeps the Penalty Early Out.
#
# Additive only: one nullable PayrollSettings column with a database default, so a backend still running the previous
# release keeps inserting rows without naming it. No data is touched: stored days change only when they are worked out
# again (a sync / refresh), and a month whose payroll is Done stays locked.

import datetime

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0202_recruitment_workforce"),
    ]

    operations = [
        migrations.AddField(
            model_name="payrollsettings",
            name="early_out_half_day_before",
            field=models.TimeField(
                blank=True,
                db_column="early_out_half_day_before",
                db_default=datetime.time(16, 30),
                default=datetime.time(16, 30),
                help_text="Staff only. Leaving before this time (and before the shift end) makes the day a Half Day. Empty = off.",
                null=True,
            ),
        ),
    ]
