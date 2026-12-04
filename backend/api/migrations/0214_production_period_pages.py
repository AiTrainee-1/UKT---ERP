# Production Payroll pages (owner 2026-12-03): the period's Confirm step, a payment batch per Mark as Paid (with its
# rows and its bank-file history) and the record of a worker moved to Missed Payroll from a finalized period. Additive:
# five new tables, nothing existing changes. The backfill puts the paid rows of every period already marked paid into
# batches: the rows one Mark as Paid paid (same person, same minute) share one; rows counted as paid by 0151 ("Cleared
# before the period workflow") share one per period. Numbered per cycle and month of the period's last day, in the order
# they were paid.

import django.db.models.deletion
import django.utils.timezone
from django.db import migrations, models
from django.db.models import Q

CYCLE_LETTER = {"weekly": "W", "biweekly": "B", "monthly": "M"}
CYCLE_CHOICES = [("weekly", "Weekly"), ("biweekly", "BiWeekly"), ("monthly", "Monthly")]
NOTE = "Cleared before the period workflow"


def batch_code(cycle: str, month: int, year: int, seq: int) -> str:
    return f"PPB-{CYCLE_LETTER.get(cycle, 'X')}-{year}-{month:02d}-{seq:03d}"


def backfill(apps, schema_editor):
    Close = apps.get_model("api", "ProductionPeriodClose")
    Payroll = apps.get_model("api", "Payroll")
    Batch = apps.get_model("api", "ProductionPaymentBatch")
    Row = apps.get_model("api", "ProductionPaymentBatchRow")

    taken = set(Row.objects.values_list("payroll_id", flat=True))
    groups = []  # (created_at, cycle, start, end, paid_by, paid_on, [rows])
    for close in Close.objects.filter(paid_at__isnull=False).order_by("paid_at", "id"):
        rows = (
            Payroll.objects.filter(
                salary_mode="shift",
                period_start=close.period_start,
                period_end=close.period_end,
                payment_status="paid",
            )
            .filter(Q(pay_cycle=close.cycle) | Q(pay_cycle__isnull=True, employee__production_pay_cycle=close.cycle))
            .exclude(source="missed_payroll")
            .order_by("payment_paid_at", "id")
        )
        by_payment: dict[tuple, list] = {}
        for p in rows:
            if p.pk in taken:
                continue
            by = p.payment_paid_by or ""
            if by == NOTE or p.payment_paid_at is None:
                key = (NOTE if by == NOTE else by, None)
            else:
                key = (by, p.payment_paid_at.replace(second=0, microsecond=0))
            by_payment.setdefault(key, []).append(p)
        for (by, at), members in by_payment.items():
            created = at or close.paid_at or django.utils.timezone.now()
            who = by or close.paid_by
            groups.append((created, close.cycle, close.period_start, close.period_end, who, close.paid_on, members))
            taken.update(p.pk for p in members)

    numbers: dict[tuple, int] = {}
    for created, cycle, start, end, by, paid_on, members in sorted(groups, key=lambda g: (g[0], g[2], g[1])):
        key = (cycle, end.month, end.year)
        if key not in numbers:
            numbers[key] = (
                Batch.objects.filter(cycle=cycle, month=end.month, year=end.year).aggregate(m=models.Max("seq"))["m"]
                or 0
            )
        numbers[key] += 1
        seq = numbers[key]
        batch = Batch.objects.create(
            cycle=cycle,
            period_start=start,
            period_end=end,
            month=end.month,
            year=end.year,
            seq=seq,
            code=batch_code(cycle, end.month, end.year, seq),
            created_at=created,
            created_by=by or "",
            paid_on=paid_on,
            employee_count=len(members),
            total_net=sum((p.final_salary for p in members), 0),
        )
        Row.objects.bulk_create(
            [Row(batch=batch, payroll_id=p.pk, employee_id=p.employee_id, net=p.final_salary) for p in members]
        )


def unfill(apps, schema_editor):
    apps.get_model("api", "ProductionPaymentBatch").objects.all().delete()


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0213_missed_payroll_batches"),
    ]

    operations = [
        migrations.CreateModel(
            name="ProductionPeriodConfirm",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("cycle", models.TextField(choices=CYCLE_CHOICES)),
                ("period_start", models.DateField()),
                ("period_end", models.DateField()),
                ("confirmed_at", models.DateTimeField()),
                ("confirmed_by", models.TextField(blank=True, default="")),
                ("snapshot", models.JSONField(blank=True, default=dict)),
            ],
            options={
                "db_table": "production_period_confirms",
                "constraints": [
                    models.UniqueConstraint(
                        fields=("cycle", "period_start", "period_end"), name="uniq_production_period_confirm"
                    )
                ],
            },
        ),
        migrations.CreateModel(
            name="ProductionPaymentBatch",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("cycle", models.TextField(choices=CYCLE_CHOICES)),
                ("period_start", models.DateField()),
                ("period_end", models.DateField()),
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
                "db_table": "production_payment_batches",
                "indexes": [
                    models.Index(fields=["cycle", "period_start", "period_end"], name="prod_pay_batch_period_idx")
                ],
                "constraints": [
                    models.UniqueConstraint(
                        fields=("cycle", "month", "year", "seq"), name="uniq_production_payment_batch_seq"
                    )
                ],
            },
        ),
        migrations.CreateModel(
            name="ProductionPaymentBatchRow",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("net", models.DecimalField(decimal_places=2, default=0, max_digits=12)),
                (
                    "batch",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="rows",
                        to="api.productionpaymentbatch",
                    ),
                ),
                (
                    "employee",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE, related_name="+", to="api.employee"
                    ),
                ),
                (
                    "payroll",
                    models.OneToOneField(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="production_batch_row",
                        to="api.payroll",
                    ),
                ),
            ],
            options={
                "db_table": "production_payment_batch_rows",
            },
        ),
        migrations.CreateModel(
            name="ProductionPaymentBankExport",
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
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="bank_exports",
                        to="api.productionpaymentbatch",
                    ),
                ),
            ],
            options={
                "db_table": "production_payment_bank_exports",
                "ordering": ["-exported_at", "-id"],
            },
        ),
        migrations.CreateModel(
            name="ProductionMissedMove",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("cycle", models.TextField(choices=CYCLE_CHOICES)),
                ("period_start", models.DateField()),
                ("period_end", models.DateField()),
                ("origin", models.TextField()),
                ("moved_at", models.DateTimeField(default=django.utils.timezone.now)),
                ("moved_by", models.TextField(blank=True, default="")),
                (
                    "entry",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="production_moves",
                        to="api.missedpayroll",
                    ),
                ),
            ],
            options={
                "db_table": "production_missed_moves",
                "indexes": [
                    models.Index(fields=["cycle", "period_start", "period_end"], name="prod_missed_move_period_idx")
                ],
                "constraints": [
                    models.UniqueConstraint(
                        fields=("entry", "cycle", "period_start", "period_end"), name="uniq_production_missed_move"
                    )
                ],
            },
        ),
        migrations.RunPython(backfill, unfill),
    ]
