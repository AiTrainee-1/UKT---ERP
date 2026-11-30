"""Staff Onboarding Automation (Phase 2, owner 2026-11-28): a selected staff candidate from registration to "Insert into
HRMS", on the HR Automation engine (api/hr_automation/: queue, portal links + one-time codes, letters, activity, compose,
variables). Production employees are out of scope.

    constants.py      statuses, sections, portal steps, document requirement defaults, vocabularies
    crypto.py         Fernet for Aadhaar / PAN / bank account and the stored portal address; masking
    records.py        reading a candidate: documents, sections, editability, validation checklist, progress, JSON
    automation.py     the emails: scheduling on each event, the queue handler, the "onboarding_candidate" variables
    services.py       HR's steps: register, edit, review, corrections, employment, letters, joining, cancel / reopen
    portal_service.py the candidate's portal: state, auto-save, uploads, submit, letters, language
    insert.py         "Insert into HRMS": one transaction, idempotent
    views.py          /api/onboarding/... (HR)       portal_views.py   /api/portal/onboarding/<token>/... (public)

Models: api/models/onboarding.py (migration 0198). Contract: api-database-reference.md "Staff Onboarding".
"""
