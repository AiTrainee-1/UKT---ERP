"""Forms - employee data collection & verification (2026-12-01). Additive only: six NEW tables (form_definitions,
form_sections, form_fields, form_submissions, form_submission_values, form_access_attempts). Nothing existing is altered
and no data is written (the default "Employee Master Data" form is created on the first GET /api/forms)."""

import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('api', '0206_contract_workforce'),
    ]

    operations = [
        migrations.CreateModel(
            name='FormDefinition',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('title', models.TextField()),
                ('description', models.TextField(blank=True, default='')),
                ('token', models.TextField(unique=True)),
                ('kind', models.TextField(default='custom')),
                ('mode', models.TextField(default='custom_fields')),
                ('status', models.TextField(db_index=True, default='draft')),
                ('enabled', models.BooleanField(default=True)),
                ('opens_at', models.DateTimeField(blank=True, null=True)),
                ('closes_at', models.DateTimeField(blank=True, null=True)),
                ('closed_message', models.TextField(blank=True, default='')),
                ('audience_type', models.TextField(default='all')),
                ('audience_filters', models.JSONField(blank=True, default=dict)),
                ('audience_employee_ids', models.JSONField(blank=True, default=list)),
                ('allow_resubmit_while_pending', models.BooleanField(default=False)),
                ('link_regenerated_at', models.DateTimeField(blank=True, null=True)),
                ('created_by', models.TextField(blank=True, default='')),
                ('updated_by', models.TextField(blank=True, default='')),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
            ],
            options={
                'db_table': 'form_definitions',
                'ordering': ['-created_at', '-id'],
                'constraints': [models.UniqueConstraint(condition=models.Q(('kind', 'master_data')), fields=('kind',), name='forms_one_master_form')],
            },
        ),
        migrations.CreateModel(
            name='FormSection',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('title', models.TextField(blank=True, default='')),
                ('description', models.TextField(blank=True, default='')),
                ('order', models.IntegerField(default=0)),
                ('form', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='sections', to='api.formdefinition')),
            ],
            options={
                'db_table': 'form_sections',
                'ordering': ['order', 'id'],
            },
        ),
        migrations.CreateModel(
            name='FormField',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('label', models.TextField()),
                ('help', models.TextField(blank=True, default='')),
                ('type', models.TextField(default='text')),
                ('options', models.JSONField(blank=True, default=list)),
                ('required', models.BooleanField(default=False)),
                ('order', models.IntegerField(default=0)),
                ('mapping', models.TextField(blank=True, null=True)),
                ('validation', models.JSONField(blank=True, default=dict)),
                ('form', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='fields', to='api.formdefinition')),
                ('section', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.CASCADE, related_name='fields', to='api.formsection')),
            ],
            options={
                'db_table': 'form_fields',
                'ordering': ['order', 'id'],
            },
        ),
        migrations.CreateModel(
            name='FormSubmission',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('status', models.TextField(db_index=True, default='pending')),
                ('version', models.IntegerField(default=1)),
                ('superseded_at', models.DateTimeField(blank=True, null=True)),
                ('mode', models.TextField(default='custom_fields')),
                ('submitted_at', models.DateTimeField(auto_now_add=True)),
                ('ip_address', models.TextField(blank=True, default='')),
                ('reviewed_by', models.TextField(blank=True, default='')),
                ('reviewed_at', models.DateTimeField(blank=True, null=True)),
                ('remark', models.TextField(blank=True, default='')),
                ('correction_remark', models.TextField(blank=True, default='')),
                ('correction_field_ids', models.JSONField(blank=True, default=list)),
                ('correction_requested_by', models.TextField(blank=True, default='')),
                ('correction_requested_at', models.DateTimeField(blank=True, null=True)),
                ('applied_by', models.TextField(blank=True, default='')),
                ('applied_at', models.DateTimeField(blank=True, null=True)),
                ('history', models.JSONField(blank=True, default=list)),
                ('employee', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='form_submissions', to='api.employee')),
                ('form', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='submissions', to='api.formdefinition')),
                ('previous', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to='api.formsubmission')),
            ],
            options={
                'db_table': 'form_submissions',
                'ordering': ['-submitted_at', '-id'],
            },
        ),
        migrations.CreateModel(
            name='FormSubmissionValue',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('field_label', models.TextField(blank=True, default='')),
                ('field_type', models.TextField(blank=True, default='text')),
                ('field_mapping', models.TextField(blank=True, null=True)),
                ('section_title', models.TextField(blank=True, default='')),
                ('order', models.IntegerField(default=0)),
                ('existing_value', models.JSONField(blank=True, null=True)),
                ('new_value', models.JSONField(blank=True, null=True)),
                ('change_kind', models.TextField(default='custom')),
                ('file', models.FileField(blank=True, default='', max_length=255, upload_to='form_uploads/%Y/%m/')),
                ('file_name', models.TextField(blank=True, default='')),
                ('file_content_type', models.TextField(blank=True, default='')),
                ('file_size', models.IntegerField(default=0)),
                ('decision', models.TextField(default='pending')),
                ('remark', models.TextField(blank=True, default='')),
                ('decided_by', models.TextField(blank=True, default='')),
                ('decided_at', models.DateTimeField(blank=True, null=True)),
                ('applied_at', models.DateTimeField(blank=True, null=True)),
                ('applied_by', models.TextField(blank=True, default='')),
                ('applied_old_value', models.JSONField(blank=True, null=True)),
                ('field', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to='api.formfield')),
                ('submission', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='values', to='api.formsubmission')),
            ],
            options={
                'db_table': 'form_submission_values',
                'ordering': ['order', 'id'],
            },
        ),
        migrations.CreateModel(
            name='FormAccessAttempt',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('employee_code', models.TextField(blank=True, default='')),
                ('ip_address', models.TextField(blank=True, default='')),
                ('success', models.BooleanField(default=False)),
                ('outcome', models.TextField(default='wrong')),
                ('user_agent', models.TextField(blank=True, default='')),
                ('created_at', models.DateTimeField(auto_now_add=True, db_index=True)),
                ('employee', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to='api.employee')),
                ('form', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.CASCADE, related_name='+', to='api.formdefinition')),
            ],
            options={
                'db_table': 'form_access_attempts',
                'ordering': ['-created_at', '-id'],
                'indexes': [models.Index(fields=['form', 'employee_code', 'created_at'], name='form_attempt_code'), models.Index(fields=['ip_address', 'created_at'], name='form_attempt_ip')],
            },
        ),
        migrations.AddIndex(
            model_name='formsubmission',
            index=models.Index(fields=['form', 'employee'], name='form_submission_form_emp'),
        ),
    ]
