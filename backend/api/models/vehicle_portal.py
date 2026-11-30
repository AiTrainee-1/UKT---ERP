"""Company Vehicle - the dedicated login portal (owner brief 2026-11-28, migration 0201): the logins of /vehicle-login,
for someone who manages the company vehicles WITHOUT an HR login and without any other HRMS module. Built exactly like a
gate login (GateDevice / GateSession / GateLoginAttempt, gate_credentials.py):

    VehicleAccount       one login: name, username (lower case, unique), the bcrypt hash + the Fernet copy (Account
                         Management -> View password), phone, email, an optional link to the HRMS employee who holds it, an
                         optional branch (null = every branch; else only that branch's vehicles, like a branch HR login),
                         on / off, and its own per-tab permissions {tab: "hidden" | "view" | "edit"}
    VehicleSession       one signed-in browser: the token's `vsid` claim is its sid, so it can be ended alone (logout) or
                         with all the others (password reset, username change, switching it off, "Sign out everywhere")
    VehicleLoginAttempt  one row per sign-in try, for the 5-wrong-in-15-minutes lock

The rules: api/vehicle_portal/ (credentials.py, access.py, views.py, admin_views.py); the decorators:
auth.require_vehicle_portal and auth.require_hr_or_vehicle_portal (every /api/vehicles/... view).
"""

from django.db import models

from .core import Branch, Employee

# The Company Vehicle tabs a portal login has a level on, in the module's order (the HR keys are vehicles.<tab>).
VEHICLE_PORTAL_TABS = ("dashboard", "fleet", "assignments", "service", "drivers", "reports", "settings")
VEHICLE_PORTAL_LEVELS = ("hidden", "view", "edit")


def default_vehicle_permissions() -> dict:
    """A new login: every tab Edit, Settings View."""
    return {tab: ("view" if tab == "settings" else "edit") for tab in VEHICLE_PORTAL_TABS}


class VehicleAccount(models.Model):
    """One Company Vehicle portal login. Never an HR login: its token (role "vehicle_portal") is refused by every endpoint
    but /api/vehicles/... and its own /api/vehicle-portal/me|logout. password_encrypted is never part of a list / detail
    payload: only POST vehicle-portal-accounts/<id>/reveal-password decrypts it. updated_at is stamped by every change
    Account Management makes, which also ends a sign-in lock of the username (credentials.login_locked_out)."""

    name = models.TextField()
    username = models.TextField(unique=True)  # stored trimmed and lower case: [a-z0-9._-]{3,40}
    password_hash = models.TextField()
    password_encrypted = models.TextField(null=True, blank=True)
    phone = models.TextField(blank=True, default="")
    email = models.TextField(blank=True, default="")
    employee = models.ForeignKey(Employee, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    # PROTECT, never SET_NULL: losing the branch must never widen a one-branch login to every branch
    branch = models.ForeignKey(Branch, null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    is_active = models.BooleanField(default=True)
    permissions = models.JSONField(default=default_vehicle_permissions)
    created_by = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_by = models.TextField(blank=True, default="")
    updated_at = models.DateTimeField(null=True, blank=True)
    last_login_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "vehicle_portal_accounts"
        ordering = ["name", "id"]


class VehicleSession(models.Model):
    """One signed-in portal browser. The account's JWT carries `vsid` = sid of one row here (NOT `jti`: auth._authenticate
    reads any jti as an HR LoginSession; not `gsid` / `rsid`: a gate's / a desk's). expires_at follows the token (moved
    on when GET vehicle-portal/me hands out a fresh one)."""

    REVOKED_LOGOUT = "logout"
    REVOKED_PASSWORD_CHANGED = "password_changed"
    REVOKED_HR_SIGNED_OUT = "hr_signed_out"
    REVOKED_DEACTIVATED = "deactivated"
    REVOKED_USERNAME_CHANGED = "username_changed"

    account = models.ForeignKey(VehicleAccount, on_delete=models.CASCADE, related_name="sessions")
    sid = models.TextField(unique=True)
    device_label = models.TextField(blank=True, default="")
    user_agent = models.TextField(blank=True, default="")
    ip_address = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField(null=True, blank=True)
    last_seen_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)
    revoked_reason = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "vehicle_portal_sessions"
        indexes = [models.Index(fields=["account", "revoked_at"], name="vehicle_portal_sess_acc_idx")]


class VehicleLoginAttempt(models.Model):
    """One row per portal sign-in try (the lock: credentials.login_locked_out). Apart from the gates' and the desks'
    tables: a username is unique per table. `username` is stored trimmed and lower case."""

    username = models.TextField()
    ip_address = models.TextField(null=True, blank=True)
    success = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "vehicle_portal_login_attempts"
        indexes = [models.Index(fields=["username", "created_at"], name="vehicle_portal_att_user_idx")]
