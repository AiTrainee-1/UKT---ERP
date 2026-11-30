# The shared HR Automation engine, Phase 1 (owner 2026-11-28).
"""Staff Onboarding, Staff Offboarding and Recruitment automation share one engine (api/hr_automation/): the email queue,
secure portal links with one-time codes, HR-editable letter templates and issued letters, the activity timeline, running
reference numbers and the engine's settings.

Additive only: ten new tables (email_attachments, automation_jobs, portal_links, portal_sessions, letter_templates,
letter_template_versions, issued_letters, hr_activity, hr_ref_counters, hr_automation_settings), and columns with database
defaults on email_message_log (to / cc / bcc addresses, the HTML sent, manual / automatic, resend_of, ref_type, job) and
email_settings (the Staff Onboarding / Staff Offboarding email switches, on). Every existing row reads exactly what it was;
reversing drops the tables and columns.
"""

import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('api', '0196_compensation_placements'),
    ]

    operations = [
        migrations.CreateModel(
            name='HrAutomationSettings',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('queue_enabled', models.BooleanField(default=True)),
                ('retry_minutes', models.IntegerField(default=15)),
                ('max_attempts', models.IntegerField(default=3)),
                ('sending_hours_start', models.TimeField(blank=True, null=True)),
                ('sending_hours_end', models.TimeField(blank=True, null=True)),
                ('portal_link_days', models.IntegerField(default=7)),
                ('otp_minutes', models.IntegerField(default=10)),
                ('otp_max_attempts', models.IntegerField(default=5)),
                ('session_hours', models.IntegerField(default=12)),
                ('default_cc', models.TextField(blank=True, default='')),
                ('hr_notify_emails', models.TextField(blank=True, default='')),
                ('seeded_letters', models.JSONField(blank=True, default=list)),
                ('updated_by', models.TextField(blank=True, default='')),
                ('updated_at', models.DateTimeField(auto_now=True)),
            ],
            options={
                'db_table': 'hr_automation_settings',
            },
        ),
        migrations.CreateModel(
            name='RefCounter',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('key', models.TextField(unique=True)),
                ('value', models.IntegerField(default=0)),
            ],
            options={
                'db_table': 'hr_ref_counters',
            },
        ),
        migrations.AddField(
            model_name='emailmessagelog',
            name='automatic',
            field=models.BooleanField(db_default=False, default=False),
        ),
        migrations.AddField(
            model_name='emailmessagelog',
            name='bcc_emails',
            field=models.TextField(blank=True, db_default='', default=''),
        ),
        migrations.AddField(
            model_name='emailmessagelog',
            name='cc_emails',
            field=models.TextField(blank=True, db_default='', default=''),
        ),
        migrations.AddField(
            model_name='emailmessagelog',
            name='is_manual',
            field=models.BooleanField(db_default=False, default=False),
        ),
        migrations.AddField(
            model_name='emailmessagelog',
            name='message_html',
            field=models.TextField(blank=True, db_default='', default=''),
        ),
        migrations.AddField(
            model_name='emailmessagelog',
            name='ref_type',
            field=models.TextField(blank=True, db_default='', default=''),
        ),
        migrations.AddField(
            model_name='emailmessagelog',
            name='resend_of',
            field=models.ForeignKey(blank=True, db_column='resend_of_id', null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='resends', to='api.emailmessagelog'),
        ),
        migrations.AddField(
            model_name='emailmessagelog',
            name='to_emails',
            field=models.TextField(blank=True, db_default='', default=''),
        ),
        migrations.AddField(
            model_name='emailsettings',
            name='offboarding_emails_enabled',
            field=models.BooleanField(db_column='offboarding_emails_enabled', db_default=True, default=True),
        ),
        migrations.AddField(
            model_name='emailsettings',
            name='onboarding_emails_enabled',
            field=models.BooleanField(db_column='onboarding_emails_enabled', db_default=True, default=True),
        ),
        migrations.CreateModel(
            name='ActivityEntry',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('module', models.TextField()),
                ('ref_type', models.TextField(blank=True, default='')),
                ('ref_id', models.IntegerField(blank=True, null=True)),
                ('event', models.TextField()),
                ('title', models.TextField()),
                ('detail', models.TextField(blank=True, default='')),
                ('actor_type', models.TextField(default='system')),
                ('actor_name', models.TextField(blank=True, default='')),
                ('data', models.JSONField(blank=True, default=dict)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
            ],
            options={
                'db_table': 'hr_activity',
                'ordering': ['-created_at', '-id'],
                'indexes': [models.Index(fields=['module', 'ref_type', 'ref_id', 'created_at'], name='hr_activity_ref_time')],
            },
        ),
        migrations.CreateModel(
            name='AutomationJob',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('module', models.TextField(default='other')),
                ('ref_type', models.TextField(blank=True, default='')),
                ('ref_id', models.IntegerField(blank=True, null=True)),
                ('stage', models.TextField(blank=True, default='')),
                ('event_key', models.TextField(unique=True)),
                ('email_type', models.TextField()),
                ('to_emails', models.TextField(blank=True, default='')),
                ('cc_emails', models.TextField(blank=True, default='')),
                ('recipient_name', models.TextField(blank=True, default='')),
                ('params', models.JSONField(blank=True, default=dict)),
                ('attachments', models.JSONField(blank=True, default=dict)),
                ('due_at', models.DateTimeField(db_index=True)),
                ('status', models.TextField(default='scheduled')),
                ('attempts', models.IntegerField(default=0)),
                ('max_attempts', models.IntegerField(default=3)),
                ('last_error', models.TextField(blank=True, default='')),
                ('cancelled_reason', models.TextField(blank=True, default='')),
                ('created_by', models.TextField(blank=True, default='system')),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('sent_log', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to='api.emailmessagelog')),
            ],
            options={
                'db_table': 'automation_jobs',
                'ordering': ['due_at', 'id'],
            },
        ),
        migrations.AddField(
            model_name='emailmessagelog',
            name='job',
            field=models.ForeignKey(blank=True, db_column='job_id', null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='email_logs', to='api.automationjob'),
        ),
        migrations.CreateModel(
            name='EmailAttachment',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('filename', models.TextField()),
                ('content_type', models.TextField(blank=True, default='')),
                ('size', models.IntegerField(default=0)),
                ('file', models.FileField(max_length=255, upload_to='email_attachments/%Y/%m/')),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('log', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='attachments', to='api.emailmessagelog')),
            ],
            options={
                'db_table': 'email_attachments',
                'ordering': ['id'],
            },
        ),
        migrations.CreateModel(
            name='LetterTemplate',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('module', models.TextField()),
                ('key', models.TextField()),
                ('name', models.TextField()),
                ('description', models.TextField(blank=True, default='')),
                ('body', models.TextField(blank=True, default='')),
                ('title', models.TextField(blank=True, default='')),
                ('ref_prefix', models.TextField(blank=True, default='LTR')),
                ('requires_ack', models.BooleanField(default=False)),
                ('salary_related', models.BooleanField(default=False)),
                ('is_active', models.BooleanField(default=True)),
                ('version', models.IntegerField(default=1)),
                ('updated_by', models.TextField(blank=True, default='')),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
            ],
            options={
                'db_table': 'letter_templates',
                'ordering': ['module', 'name', 'id'],
                'constraints': [models.UniqueConstraint(fields=('module', 'key'), name='letter_template_module_key_uniq')],
            },
        ),
        migrations.CreateModel(
            name='IssuedLetter',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('template_version', models.IntegerField(default=1)),
                ('module', models.TextField()),
                ('ref_type', models.TextField(blank=True, default='')),
                ('ref_id', models.IntegerField(blank=True, null=True)),
                ('ref_no', models.TextField(unique=True)),
                ('title', models.TextField(blank=True, default='')),
                ('rendered_body', models.TextField(blank=True, default='')),
                ('pdf', models.FileField(blank=True, default='', max_length=255, upload_to='issued_letters/%Y/%m/')),
                ('issued_by', models.TextField(blank=True, default='')),
                ('issued_at', models.DateTimeField(auto_now_add=True)),
                ('requires_ack', models.BooleanField(default=False)),
                ('ack_status', models.TextField(default='not_required')),
                ('acknowledged_at', models.DateTimeField(blank=True, null=True)),
                ('ack_name', models.TextField(blank=True, default='')),
                ('ack_ip', models.TextField(blank=True, default='')),
                ('ack_remark', models.TextField(blank=True, default='')),
                ('revoked_at', models.DateTimeField(blank=True, null=True)),
                ('revoked_reason', models.TextField(blank=True, default='')),
                ('employee', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='issued_letters', to='api.employee')),
                ('sent_log', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to='api.emailmessagelog')),
                ('superseded_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to='api.issuedletter')),
                ('template', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name='issued', to='api.lettertemplate')),
            ],
            options={
                'db_table': 'issued_letters',
                'ordering': ['-issued_at', '-id'],
            },
        ),
        migrations.CreateModel(
            name='LetterTemplateVersion',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('version', models.IntegerField()),
                ('title', models.TextField(blank=True, default='')),
                ('body', models.TextField(blank=True, default='')),
                ('saved_by', models.TextField(blank=True, default='')),
                ('saved_at', models.DateTimeField(auto_now_add=True)),
                ('template', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='versions', to='api.lettertemplate')),
            ],
            options={
                'db_table': 'letter_template_versions',
                'ordering': ['-version', '-id'],
            },
        ),
        migrations.CreateModel(
            name='PortalLink',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('purpose', models.TextField()),
                ('ref_type', models.TextField(blank=True, default='')),
                ('ref_id', models.IntegerField(blank=True, null=True)),
                ('email', models.TextField()),
                ('token_hash', models.CharField(max_length=64, unique=True)),
                ('created_by', models.TextField(blank=True, default='')),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('expires_at', models.DateTimeField()),
                ('revoked_at', models.DateTimeField(blank=True, null=True)),
                ('first_opened_at', models.DateTimeField(blank=True, null=True)),
                ('last_opened_at', models.DateTimeField(blank=True, null=True)),
                ('open_count', models.IntegerField(default=0)),
                ('otp_hash', models.TextField(blank=True, default='')),
                ('otp_expires_at', models.DateTimeField(blank=True, null=True)),
                ('otp_sent_at', models.DateTimeField(blank=True, null=True)),
                ('otp_attempts', models.IntegerField(default=0)),
                ('otp_verified_at', models.DateTimeField(blank=True, null=True)),
            ],
            options={
                'db_table': 'portal_links',
                'ordering': ['-created_at', '-id'],
                'indexes': [models.Index(fields=['purpose', 'ref_type', 'ref_id'], name='portal_link_ref')],
            },
        ),
        migrations.CreateModel(
            name='PortalSession',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('session_hash', models.CharField(max_length=64, unique=True)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('expires_at', models.DateTimeField()),
                ('last_seen_at', models.DateTimeField(blank=True, null=True)),
                ('ip', models.TextField(blank=True, default='')),
                ('user_agent', models.TextField(blank=True, default='')),
                ('revoked_at', models.DateTimeField(blank=True, null=True)),
                ('link', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='sessions', to='api.portallink')),
            ],
            options={
                'db_table': 'portal_sessions',
                'ordering': ['-created_at', '-id'],
            },
        ),
        migrations.AddIndex(
            model_name='automationjob',
            index=models.Index(fields=['status', 'due_at'], name='automation_job_status_due'),
        ),
        migrations.AddIndex(
            model_name='automationjob',
            index=models.Index(fields=['module', 'ref_type', 'ref_id'], name='automation_job_ref'),
        ),
        migrations.AddIndex(
            model_name='issuedletter',
            index=models.Index(fields=['module', 'ref_type', 'ref_id'], name='issued_letter_ref'),
        ),
    ]
