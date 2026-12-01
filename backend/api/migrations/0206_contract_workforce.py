# Employees -> Contractor Employees (owner brief 2026-12-01, models/contract_workforce.py).
"""Additive only: five NEW tables (contract_contractors + its unit link table contract_contractor_units, contract_workers,
contract_worker_devices, contract_punches, contract_presence_days). Nothing existing is altered and no data is written.
Contract workers are not employees: no new column points at employees."""

import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('api', '0205_comp_expiry'),
    ]

    operations = [
        migrations.CreateModel(
            name='Contractor',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('name', models.TextField()),
                ('firm_name', models.TextField(blank=True, default='')),
                ('contact_person', models.TextField(blank=True, default='')),
                ('phone', models.TextField(blank=True, default='')),
                ('email', models.TextField(blank=True, default='')),
                ('gstin', models.TextField(blank=True, default='')),
                ('address', models.TextField(blank=True, default='')),
                ('status', models.TextField(default='active')),
                ('notes', models.TextField(blank=True, default='')),
                ('created_by', models.TextField(blank=True, default='')),
                ('updated_by', models.TextField(blank=True, default='')),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('units', models.ManyToManyField(blank=True, db_table='contract_contractor_units', related_name='contractors', to='api.branch')),
            ],
            options={
                'db_table': 'contract_contractors',
                'ordering': ['name', 'id'],
            },
        ),
        migrations.CreateModel(
            name='ContractWorker',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('code', models.TextField(unique=True)),
                ('device_user_id', models.TextField(unique=True)),
                ('name', models.TextField()),
                ('phone', models.TextField(blank=True, default='')),
                ('gender', models.TextField(blank=True, default='')),
                ('work_type', models.TextField(blank=True, default='')),
                ('joining_date', models.DateField(blank=True, null=True)),
                ('status', models.TextField(default='active')),
                ('left_on', models.DateField(blank=True, null=True)),
                ('id_proof_type', models.TextField(blank=True, default='')),
                ('id_proof_number', models.TextField(blank=True, default='')),
                ('notes', models.TextField(blank=True, default='')),
                ('created_by', models.TextField(blank=True, default='')),
                ('updated_by', models.TextField(blank=True, default='')),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('contractor', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name='workers', to='api.contractor')),
                ('unit', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='contract_workers', to='api.branch')),
            ],
            options={
                'db_table': 'contract_workers',
                'ordering': ['code', 'id'],
            },
        ),
        migrations.CreateModel(
            name='ContractPunch',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('date', models.DateField()),
                ('time', models.TimeField()),
                ('device_serial', models.TextField(blank=True, default='')),
                ('source', models.TextField(default='sync')),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('device', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='contract_punches', to='api.biometricdevice')),
                ('worker', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='punches', to='api.contractworker')),
            ],
            options={
                'db_table': 'contract_punches',
                'ordering': ['date', 'time', 'id'],
            },
        ),
        migrations.CreateModel(
            name='ContractPresenceDay',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('date', models.DateField()),
                ('status', models.TextField()),
                ('first_punch', models.TimeField(blank=True, null=True)),
                ('last_punch', models.TimeField(blank=True, null=True)),
                ('punch_count', models.IntegerField(default=0)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('contractor', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to='api.contractor')),
                ('unit', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to='api.branch')),
                ('worker', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='presence_days', to='api.contractworker')),
            ],
            options={
                'db_table': 'contract_presence_days',
                'ordering': ['date', 'worker_id'],
            },
        ),
        migrations.CreateModel(
            name='ContractWorkerDevice',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('enrolled', models.BooleanField(default=False)),
                ('enrolled_at', models.DateTimeField(blank=True, null=True)),
                ('enrolled_by', models.TextField(blank=True, default='')),
                ('first_punch_at', models.DateTimeField(blank=True, null=True)),
                ('last_punch_at', models.DateTimeField(blank=True, null=True)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('device', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.CASCADE, related_name='contract_worker_links', to='api.biometricdevice')),
                ('worker', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='device_links', to='api.contractworker')),
            ],
            options={
                'db_table': 'contract_worker_devices',
                'ordering': ['worker_id', 'device_id', 'id'],
            },
        ),
        migrations.AddIndex(
            model_name='contractworker',
            index=models.Index(fields=['contractor', 'status'], name='contract_worker_contr_idx'),
        ),
        migrations.AddIndex(
            model_name='contractworker',
            index=models.Index(fields=['unit', 'status'], name='contract_worker_unit_idx'),
        ),
        migrations.AddIndex(
            model_name='contractpunch',
            index=models.Index(fields=['date'], name='contract_punch_date_idx'),
        ),
        migrations.AddConstraint(
            model_name='contractpunch',
            constraint=models.UniqueConstraint(fields=('worker', 'date', 'time', 'device_serial'), name='contract_punch_unique'),
        ),
        migrations.AddIndex(
            model_name='contractpresenceday',
            index=models.Index(fields=['date', 'status'], name='contract_presence_date_idx'),
        ),
        migrations.AddConstraint(
            model_name='contractpresenceday',
            constraint=models.UniqueConstraint(fields=('worker', 'date'), name='contract_presence_day_unique'),
        ),
        migrations.AddConstraint(
            model_name='contractworkerdevice',
            constraint=models.UniqueConstraint(fields=('worker', 'device'), name='contract_worker_device_unique'),
        ),
        migrations.AddConstraint(
            model_name='contractworkerdevice',
            constraint=models.UniqueConstraint(condition=models.Q(('device__isnull', True)), fields=('worker',), name='contract_worker_any_device_unique'),
        ),
    ]
