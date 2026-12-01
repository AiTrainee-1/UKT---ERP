# Compensation claim deadline (owner brief 2026-12-02, comp_window.py): request until day N of the next month, use only on
# days of the earned month; the carry forward switched off.
"""Additive only.

compensation_config.expiry_claim_until_day (integer, db_default 8): compensation earned in month M may be REQUESTED until
this day of M+1 (0 = the last day of M). An older backend still running during a rolling deploy inserts the row without
naming it.

compensation_config.expiry_carry_enabled: its default (and database default) becomes false, and the data step sets the
stored company row to false (owner decision 2026-12-02: carry forward OFF; the setting stays in Settings). Idempotent:
running it again changes nothing. Reversing it leaves the stored value alone (the old default is restored by the schema
step only).
"""

from django.db import migrations, models


def carry_forward_off(apps, schema_editor):
    CompensationConfig = apps.get_model("api", "CompensationConfig")
    CompensationConfig.objects.filter(expiry_carry_enabled=True).update(expiry_carry_enabled=False)


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0208_employee_profile_documents"),
    ]

    operations = [
        migrations.AddField(
            model_name="compensationconfig",
            name="expiry_claim_until_day",
            field=models.IntegerField(db_column="expiry_claim_until_day", db_default=8, default=8),
        ),
        migrations.AlterField(
            model_name="compensationconfig",
            name="expiry_carry_enabled",
            field=models.BooleanField(db_column="expiry_carry_enabled", db_default=False, default=False),
        ),
        migrations.RunPython(carry_forward_off, migrations.RunPython.noop),
    ]
