"""Company Vehicle - the dedicated login portal (owner brief 2026-11-28): /vehicle-login for someone who manages the
company vehicles WITHOUT an HR login and without any other HRMS module. The SAME backend as the HR pages (/hr/vehicles):
the portal's pages call /api/vehicles/... with their own token, so data, rules and workflows are shared, never copied.
Built exactly like a gate login (gate_credentials.py, gate_monitor_views.py, gate_admin_views.py).

    credentials.py   passwords (bcrypt + the Fernet copy for View password), sessions (`vsid`), the sign-in lock
    access.py        what a portal token may do on /api/vehicles/...: the tab of the path, the login's own levels
    views.py         /api/vehicle-portal/login | me | logout (the portal's own session)
    admin_views.py   /api/vehicle-portal-accounts/... (Account Management -> Vehicle portal logins, Super Admin only)
    urls.py

Decorators: auth.require_vehicle_portal, auth.require_hr_or_vehicle_portal (every /api/vehicles/... view). Models:
api/models/vehicle_portal.py (migration 0201). Contract: api-database-reference.md "Company Vehicle - dedicated portal".
"""
