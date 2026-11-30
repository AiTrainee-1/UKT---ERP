"""The shared HR Automation engine (Phase 1, owner 2026-11-28).

Staff Onboarding, Staff Offboarding and Recruitment (phases 2-4) are built on these parts, each in its own file:

    mail.py        compose / preview / resend an HR-written email (email_service.send_email underneath, every send logged
                   with its recipients, HTML and attachments)
    variables.py   the {{variables}} a record offers (company details + a provider per record type) and how they render
    queue.py       the persistent email queue: schedule / cancel / tick / send now / retry, idempotent by event key
    scheduler.py   the 60-second job that runs queue.tick (started from apps.py)
    portal.py      secure external links opened with an e-mailed one-time code, and their sessions
    letters.py     HR-editable letter templates, the PDF, issuing / acknowledging / revoking letters
    activity.py    the timeline of a record
    refs.py        atomic running reference numbers
    views.py       the HR endpoints (/api/hr-automation/...) and the public portal endpoints (/api/portal/...)

Models: api/models/hr_automation.py (migration 0197).
"""
