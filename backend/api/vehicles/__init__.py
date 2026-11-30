"""Company Vehicle (owner brief 2026-11-28): the company's vehicles - which are available, which are in use, who has them,
temporarily or permanently - with their service and maintenance, drivers, reports and settings. An independent module
(sidebar: Recruitment section -> Company Vehicle, /hr/vehicles/<tab>) that reads the HRMS employees and branches and
changes nothing else.

    constants.py      statuses, labels, the owner's status colours, types, document kinds, report kinds
    records.py        the refusal type, input parsing, branch scope, the time rules (trip status, overdue, the window a
                      trip blocks), a vehicle's availability, alerts
    files.py          photos (compressed) and invoices through the default storage; signed photo links
    services.py       every write and its rules (no overlapping trips under a row lock, status rules, permanent history)
    serializers.py    the JSON
    dashboard.py      the live board
    reports.py        the six reports; exports.py their Excel / PDF (the Report Center's writers and letterhead)
    notifications.py  the overdue email to HR (OFF by default); scheduler.py runs it every 5 minutes
    views.py, urls.py /api/vehicles/...

Models: api/models/vehicles.py (migration 0200). Contract: api-database-reference.md "Company Vehicle".
"""
