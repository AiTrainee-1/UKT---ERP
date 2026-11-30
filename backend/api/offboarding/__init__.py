"""Staff Resignation & Offboarding Automation (Phase 3, owner 2026-11-28): a staff member's exit from the resignation to
the last document, on the HR Automation engine (api/hr_automation/: queue, portal links + one-time codes, letters,
activity, compose, variables). The resignation is the existing ResignationRequest (its additive offboarding columns), so
the mobile app, the Employee Web App, the HOD screens and the Requests hub keep working unchanged. Production employees
are out of scope. Owner decision: the employee stays ACTIVE through the notice period; only Confirm Employee Separation
makes them inactive.

    constants.py      stages, clearance departments, separation tasks, settlement statuses / chain / item codes, the exit
                      interview's questions
    records.py        reading a resignation: notice + last working day maths, clearance progress, the derived stage,
                      the separation checklist, stage durations
    automation.py     the emails: planning on each event, the queue handler, the "resignation" variables of the module
    services.py       the hooks of the existing flow and HR's steps (acceptance, last working day, early release, waiver,
                      withdrawal, handover, clearance, letters, Confirm Employee Separation, completion, settings)
    settlement.py     the full & final settlement: prepare (Missed Payroll engine preview, leave, compensation, bonus,
                      gratuity, advances), edits, the approval chain, payment, the bank file
    portal_service.py the exit portal, a department's clearance, an external settlement reviewer
    serializers.py    the HR pages' JSON
    views.py          /api/offboarding/... (HR)       portal_views.py   /api/portal/offboarding|exit-clearance|
                                                                        settlement-review/<token>/... (public)

Models: api/models/offboarding.py + ResignationRequest's columns (migration 0199). Contract: api-database-reference.md
"Staff Offboarding".
"""
