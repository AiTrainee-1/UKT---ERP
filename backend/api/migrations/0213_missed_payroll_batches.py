# Missed Payroll payment batches (owner 2026-12-03): every Mark as Paid on the Missed Payroll page makes one batch of the
# entries paid together; the bank file is made per batch, with a history of its downloads. Additive: two new tables and a
# nullable column. The backfill puts every entry already paid into a batch: the ones paid together (same kind, month,
# year, minute and person) share one, numbered per kind and month in the order they were paid.

import django.db.models.deletion
import django.utils.timezone
from django.db import migrations, models

KIND_LETTER = {"staff": "S", "production": "P"}


def batch_code(kind: str, month: int, year: int, seq: int) -> str:
    return f"MPB-{KIND_LETTER.get(kind, 'X')}-{year}-{month:02d}-{seq:03d}"


def backfill(apps, schema_editor):
    """Every paid Missed Payroll entry without a batch goes into one: grouped by (kind, month, year, paid_at to the minute,
    paid_by), numbered per (kind, month, year) in the order they were paid."""
    MissedPayroll = apps.get_model("api", "MissedPayroll")
    Batch = apps.get_model("api", "MissedPayrollBatch")
    paid = MissedPayroll.objects.filter(status="paid", batch__isnull=True).order_by("paid_at", "id")
    groups: dict[tuple, list] = {}
    for entry in paid:
        at = entry.paid_at.replace(second=0, microsecond=0) if entry.paid_at else None
        key = (entry.kind, entry.month, entry.year, at, entry.paid_by or "")
        groups.setdefault(key, []).append(entry)
    numbers: dict[tuple, int] = {}
    for (kind, month, year, at, by), entries in groups.items():
        month_key = (kind, month, year)
        if month_key not in numbers:
            numbers[month_key] = (
                Batch.objects.filter(kind=kind, month=month, year=year).aggregate(m=models.Max("seq"))["m"] or 0
            )
        numbers[month_key] += 1
        seq = numbers[month_key]
        paid_on = next((e.paid_on for e in entries if e.paid_on), None)
        batch = Batch.objects.create(
            kind=kind,
            month=month,
            year=year,
            seq=seq,
            code=batch_code(kind, month, year, seq),
            created_at=entries[0].paid_at or django.utils.timezone.now(),
            created_by=by,
            paid_on=paid_on,
            employee_count=len(entries),
            total_net=sum((e.net for e in entries), 0),
        )
        MissedPayroll.objects.filter(pk__in=[e.pk for e in entries]).update(batch=batch)


def unfill(apps, schema_editor):
    MissedPayroll = apps.get_model("api", "MissedPayroll")
    Batch = apps.get_model("api", "MissedPayrollBatch")
    MissedPayroll.objects.filter(batch__isnull=False).update(batch=None)
    Batch.objects.all().delete()


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0212_staff_payroll_pages"),
    ]

    operations = [
        migrations.CreateModel(
            name="MissedPayrollBatch",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("kind", models.TextField(default="staff")),
                ("month", models.PositiveSmallIntegerField()),
                ("year", models.PositiveSmallIntegerField()),
                ("seq", models.PositiveIntegerField()),
                ("code", models.TextField(unique=True)),
                ("created_at", models.DateTimeField(default=django.utils.timezone.now)),
                ("created_by", models.TextField(blank=True, default="")),
                ("paid_on", models.DateField(blank=True, null=True)),
                ("employee_count", models.PositiveIntegerField(default=0)),
                ("total_net", models.DecimalField(decimal_places=2, default=0, max_digits=14)),
            ],
            options={
                "db_table": "missed_payroll_batches",
                "indexes": [models.Index(fields=["kind", "year", "month"], name="missed_payroll_batch_month_idx")],
                "constraints": [
                    models.UniqueConstraint(fields=("kind", "month", "year", "seq"), name="uniq_missed_payroll_batch_seq")
                ],
            },
        ),
        migrations.CreateModel(
            name="MissedPayrollBankExport",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("exported_at", models.DateTimeField(default=django.utils.timezone.now)),
                ("exported_by", models.TextField(blank=True, default="")),
                ("file_name", models.TextField(blank=True, default="")),
                ("rows", models.PositiveIntegerField(default=0)),
                ("total", models.DecimalField(decimal_places=2, default=0, max_digits=14)),
                (
                    "batch",
                    models.ForeignKey(
                        db_column="batch_id",
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="bank_exports",
                        to="api.missedpayrollbatch",
                    ),
                ),
            ],
            options={
                "db_table": "missed_payroll_bank_exports",
                "ordering": ["-exported_at", "-id"],
            },
        ),
        migrations.AddField(
            model_name="missedpayroll",
            name="batch",
            field=models.ForeignKey(
                blank=True,
                db_column="batch_id",
                null=True,
                on_delete=django.db.models.deletion.SET_NULL,
                related_name="entries",
                to="api.missedpayrollbatch",
            ),
        ),
        migrations.RunPython(backfill, unfill),
    ]
