"""Recruitment & Workforce (Phase 4, owner 2026-11-28/30), on the HR Automation engine (api/hr_automation/) and joined to
Staff Onboarding (api/onboarding/) and Staff Offboarding (api/offboarding/). Each part in its own file:

    constants.py     statuses, stages, sources, modes (pure data)
    common.py        reading a body, refusals, the salary rule, branch scope, paging
    config.py        Settings -> Recruitment (RecruitmentSettings)
    headcount.py     department / designation headcount: sanctioned, active, joining, leaving, open, gap; history
    requisitions.py  hiring requirements: raise, HR decision (requisition_approve), MD step, hold / cancel / reopen /
                     filled, suggestions
    openings.py      job openings (the Job table): create, publish / pause / close / duplicate
    applicants.py    applicants: duplicates, the resume, screening, stages, rejection email, bulk, Start onboarding,
                     retention
    interviews.py    interview rounds: schedule + invitation (.ics), feedback, reminders, the schedule list
    screening_ai.py  Gemini (PII-redacted text) blended with the local scorer, the local fallback
    careers.py       the public careers page and application form
    integration.py   hooks from onboarding / offboarding, New Joinees' source, the dashboard's figures
    automation.py    the queue handler (module "recruitment") and the {{variables}} of its records
    background.py    work off the request (a public application's screening)
    views.py, urls.py

Models: api/models/recruitment_plus.py + additive columns on Job / Applicant / ScreeningCandidate / OnboardingCandidate
(migration 0202_recruitment_workforce). Tests: api/tests_recruitment_workforce.py.
"""
