# No automatic compensation from 1 Oct 2026 (owner decision 2026-12-01; compensation_rules.AUTO_COMPENSATION_END).
"""Data step, idempotent, plus the default of one column:

* compensation_config.ot_claims_from -> 2026-10-01 when it is later (production and dev: 2026-11-01). October's Type 1 /
  Type 2 OT records become chosen-date items (ot_claims.py); their claim deadline has passed, so they show as EXPIRED
  (the owner's choice: no one-time claim window). HR's Pay of Type 2 stays as it is. The column's default (and database
  default) becomes 2026-10-01 too, so a row created later starts the same way (an older backend still running during a
  rolling deploy keeps inserting rows without naming it).
* counts the stored days on/after 1 Oct 2026 that still carry an automatic late-in allowance or an old-rule birthday
  paid day. Those days are worked out again at the END of this same `migrate` run by api/auto_compensation_cleanup.py
  (a post_migrate receiver), not here: the attendance engine reads today's models, and running it inside a migration
  would fail the day a later migration of the same deploy adds a column to a table the engine reads. Only those days
  change (attendance only); payroll is never touched and nothing is sent.

Running it again changes nothing. Reversing it restores nothing: the engine refuses the automatic rules from 1 Oct 2026
whatever ot_claims_from says.
"""

import datetime

from django.db import migrations, models

AUTO_COMPENSATION_END = datetime.date(2026, 10, 1)  # frozen copy of compensation_rules.AUTO_COMPENSATION_END


def no_auto_compensation(apps, schema_editor):
    CompensationConfig = apps.get_model("api", "CompensationConfig")
    AttendanceDayRecord = apps.get_model("api", "AttendanceDayRecord")

    moved = CompensationConfig.objects.filter(ot_claims_from__gt=AUTO_COMPENSATION_END).update(
        ot_claims_from=AUTO_COMPENSATION_END
    )
    days = AttendanceDayRecord.objects.filter(date__gte=AUTO_COMPENSATION_END).exclude(source="manual")
    allowance = days.filter(
        compensation_minutes__gt=0, compensation_note__contains="late-in allowance earned from"
    ).count()
    birthday = days.filter(
        compensation_kind="birthday", compensation_note__contains="Birthday: paid compensation leave for the whole day"
    ).count()
    if allowance or birthday:  # a database with history (a fresh one has none: nothing to say)
        print(
            f"\n  0210: ot_claims_from moved to {AUTO_COMPENSATION_END.isoformat()} on {moved} row(s); "
            f"{allowance} stored allowance day(s) (approved-claim days included) and {birthday} old-rule birthday "
            "day(s) from that day are checked and worked out again at the end of this migrate."
        )


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0209_comp_claim_deadline"),
    ]

    operations = [
        migrations.AlterField(
            model_name="compensationconfig",
            name="ot_claims_from",
            field=models.DateField(
                db_column="ot_claims_from",
                db_default=datetime.date(2026, 10, 1),
                default=datetime.date(2026, 10, 1),
            ),
        ),
        migrations.RunPython(no_auto_compensation, migrations.RunPython.noop),
    ]
