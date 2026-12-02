"""Sunday / holiday work valued by the system and claimed like a Type 2 OT shift (owner brief 2026-12-02, off_day_work.py).

Additive only:
  * OvertimeRecord.ot_type gains the choice "off_day" (no SQL): one row per worked Sunday / declared holiday / off Saturday
    of a staff employee, hidden from OvertimeRecord.objects (OvertimeRecordManager), written by the OT detection job / the
    employee's Type 2 list (off_day_work.sync_off_days);
  * CompensationConfig.off_day_claims_from (db_default 1 Oct 2026 = compensation_rules.AUTO_COMPENSATION_END): the first
    day whose work follows these rules; days before it keep the earlier holiday-work rules."""

import datetime

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0210_no_auto_compensation"),
    ]

    operations = [
        migrations.AlterField(
            model_name="overtimerecord",
            name="ot_type",
            field=models.CharField(
                choices=[
                    ("legacy", "Legacy"),
                    ("allowance", "Next-day allowance"),
                    ("shift", "Shift-based"),
                    ("off_day", "Sunday / holiday work"),
                ],
                db_column="ot_type",
                db_default="legacy",
                default="legacy",
                max_length=10,
            ),
        ),
        migrations.AddField(
            model_name="compensationconfig",
            name="off_day_claims_from",
            field=models.DateField(
                db_column="off_day_claims_from",
                db_default=datetime.date(2026, 10, 1),
                default=datetime.date(2026, 10, 1),
            ),
        ),
    ]
