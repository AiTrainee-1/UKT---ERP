# Production Payroll, weekly source of truth (owner 2026-12-04, production_consolidation.py): payroll is generated on the
# Weekly page only, for every production worker, and each weekly row is stamped with the worker's pay category (Weekly /
# BiWeekly / Monthly / unassigned) so only that category's page pays it. Additive: one nullable column, nothing existing
# changes (a row from before keeps NULL: its category is its pay_cycle). The BiWeekly / Monthly "first week" anchors need
# no data step: until HR saves one in Settings it is derived at read time from the old first period start
# (production_consolidation.first_week).

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0214_production_period_pages"),
    ]

    operations = [
        migrations.AddField(
            model_name="payroll",
            name="pay_category",
            field=models.TextField(blank=True, db_column="pay_category", null=True),
        ),
    ]
