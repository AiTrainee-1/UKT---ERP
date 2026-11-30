"""
Account Management -> Vehicle portal logins: the Company Vehicle portal's logins under /api/vehicle-portal-accounts.
Super Admin only, like every other Account Management endpoint (auth.require_super_admin; the permission tree shows the
tab as account_management.vehicle_logins, locked "Super Admin only", and the HR permission middleware maps no key here).

    GET    vehicle-portal-accounts                       every login (?q name / username / phone / email / employee,
                                                         ?status=active|inactive, ?branchId; "all" = every branch)
    POST   vehicle-portal-accounts                       add one {name, username, password, phone?, email?, employeeId?,
                                                         branchId? (null = every branch), isActive?, permissions?}
    GET    vehicle-portal-accounts/<id>                  one login + its signed-in browsers (`sessions`)
    PATCH  vehicle-portal-accounts/<id>                  change it (any of the POST keys; `permissions` may name only some
                                                         tabs). A new username or password, or switching it off, signs it
                                                         out everywhere; permissions and branch apply on the next request.
    DELETE vehicle-portal-accounts/<id>                  a login that never signed in is deleted; one that did is switched
                                                         off instead (its history stays) -> {deleted, deactivated, account?}
    POST   vehicle-portal-accounts/<id>/password         {password}: reset it; every session ends -> {account, signedOut}
    POST   vehicle-portal-accounts/<id>/reveal-password  {password} (audited "view_password"), or 409 not_stored: fails
                                                         closed when no readable copy is kept (set a new password)
    POST   vehicle-portal-accounts/<id>/sign-out-everywhere   end every session -> {signedOut}
    GET    vehicle-portal-accounts/<id>/sessions         its sessions, newest first (?open=1 only the signed-in ones)
    GET    vehicle-portal-accounts/<id>/login-history    its sign-in tries, newest first (?page, ?pageSize <= 200)

Rules: username 3-40 characters [a-z0-9._-] (stored lower case), unique among the portal logins and not an HR login's
username; password 8-128 characters with a letter and a digit; permissions {tab: hidden | view | edit} over dashboard,
fleet, assignments, service, drivers, reports, settings with at least one tab open (default: every tab edit, settings
view). Refusals {error, code}: 400 invalid / no_access, 404 not_found / employee_not_found / branch_not_found, 409
username_taken / username_hr / not_stored. No payload ever holds the hash, the encrypted copy or a password (but the
reveal's). Every change is audit-logged under module "user_management" as "Vehicle portal login: ..." and stamps
updated_at / updated_by, which also ends a sign-in lock of the username (credentials.login_locked_out).
"""

from __future__ import annotations

import re

from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db.models import Count, Max, Q
from django.utils import timezone
from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from ..audit_utils import log_action
from ..auth import get_hr_display_name, require_super_admin
from ..models import Branch, Employee, HRUser, VehicleAccount, VehicleLoginAttempt, VehicleSession
from ..vehicles.serializers import branch_json
from . import credentials as vpc
from .access import InvalidPermissions, clean_permissions, permissions_of, summary

AUDIT_MODULE = "user_management"
MAX_NAME = 120
MAX_PHONE = 30
MAX_EMAIL = 254
DEFAULT_PAGE_SIZE = 50
MAX_PAGE_SIZE = 200
MAX_SESSIONS = 100
NOT_STORED = {
    "error": "This login's password cannot be shown (no readable copy is kept). Set a new password to see it.",
    "code": "not_stored",
}
_PHONE_RE = re.compile(r"[0-9+\-() ]*")


class _Refused(Exception):
    def __init__(self, message: str, code: str = "invalid", status: int = 400):
        super().__init__(message)
        self.message, self.code, self.status = message, code, status

    def response(self) -> Response:
        return Response({"error": self.message, "code": self.code}, status=self.status)


def _iso(value):
    return value.isoformat() if value else None


def _employee_json(e) -> dict | None:
    if e is None:
        return None
    return {"id": e.pk, "name": f"{e.first_name} {e.last_name}".strip(), "employeeCode": e.employee_code}


# ── the numbers beside each login ─────────────────────────────────────────────


def _extras(ids: list[int]) -> dict:
    """{account id: {openSessions, lastSeenAt, everSignedIn}} in two grouped queries whatever the number of logins."""
    if not ids:
        return {}
    live = dict(
        vpc.live_sessions(ids).order_by().values("account_id").annotate(n=Count("id")).values_list("account_id", "n")
    )
    seen = {
        row["account_id"]: row
        for row in VehicleSession.objects.filter(account_id__in=ids)
        .order_by()
        .values("account_id")
        .annotate(n=Count("id"), last=Max("last_seen_at"))
    }
    return {
        i: {
            "openSessions": live.get(i, 0),
            "lastSeenAt": (seen.get(i) or {}).get("last"),
            "everSignedIn": bool((seen.get(i) or {}).get("n")),
        }
        for i in ids
    }


def account_json(a: VehicleAccount, extra: dict | None = None) -> dict:
    """A login as Account Management shows it. Never the password, its hash or the encrypted copy."""
    if extra is None:
        extra = _extras([a.id]).get(a.id) or {}
    permissions = permissions_of(a)
    return {
        "id": a.id,
        "name": a.name,
        "username": a.username,
        "phone": a.phone or "",
        "email": a.email or "",
        "employee": _employee_json(a.employee) if a.employee_id else None,
        "branch": branch_json(a.branch) if a.branch_id else None,
        "isActive": a.is_active,
        "permissions": permissions,
        "permissionsSummary": summary(permissions),
        "passwordViewable": vpc.password_viewable(a),
        "openSessions": extra.get("openSessions", 0),
        "lastSeenAt": _iso(extra.get("lastSeenAt")),
        "lastLoginAt": _iso(a.last_login_at),
        "createdBy": a.created_by or "",
        "createdAt": _iso(a.created_at),
        "updatedBy": a.updated_by or "",
        "updatedAt": _iso(a.updated_at),
        "canDelete": a.last_login_at is None and not extra.get("everSignedIn", False),
    }


def _session_json(s: VehicleSession, now) -> dict:
    is_open = s.revoked_at is None and (s.expires_at is None or s.expires_at > now)
    return {
        "id": s.id,
        "deviceLabel": s.device_label or "Unknown browser",
        "userAgent": s.user_agent or "",
        "ipAddress": s.ip_address,
        "createdAt": _iso(s.created_at),
        "lastSeenAt": _iso(s.last_seen_at),
        "expiresAt": _iso(s.expires_at),
        "revokedAt": _iso(s.revoked_at),
        "revokedReason": s.revoked_reason,
        "isOpen": is_open,
    }


def _accounts():
    return VehicleAccount.objects.select_related("branch", "employee")


def _account(pk: int) -> VehicleAccount | None:
    return _accounts().filter(pk=pk).first()


def _not_found() -> Response:
    return Response({"error": "Vehicle portal login not found.", "code": "not_found"}, status=404)


# ── input ─────────────────────────────────────────────────────────────────────


def _name(data) -> str:
    value = data.get("name")
    value = " ".join(value.split()) if isinstance(value, str) else ""
    if not value:
        raise _Refused("Name is required.")
    if len(value) > MAX_NAME:
        raise _Refused(f"Name can be at most {MAX_NAME} characters.")
    return value


def _username(data, exclude_id: int | None = None) -> str:
    value, problem = vpc.username_problem(data.get("username"))
    if problem:
        raise _Refused(problem)
    taken = VehicleAccount.objects.filter(username__iexact=value)
    if exclude_id is not None:
        taken = taken.exclude(pk=exclude_id)
    if taken.exists():
        raise _Refused("That username is already taken by another vehicle portal login.", "username_taken", 409)
    if HRUser.objects.filter(username__iexact=value).exists():
        raise _Refused("That username is an HR login's: choose another, to avoid confusion.", "username_hr", 409)
    return value


def _password(data) -> str:
    value = data.get("password")
    problem = vpc.password_problem(value)
    if problem:
        raise _Refused(problem)
    return value


def _phone(data) -> str:
    value = data.get("phone")
    if value is None:
        return ""
    if not isinstance(value, str):
        raise _Refused("Phone must be text.")
    value = value.strip()
    if len(value) > MAX_PHONE or not _PHONE_RE.fullmatch(value):
        raise _Refused("Phone may have digits, spaces, +, - and brackets only (at most 30).")
    return value


def _email(data) -> str:
    value = data.get("email")
    if value is None:
        return ""
    if not isinstance(value, str):
        raise _Refused("Email must be text.")
    value = value.strip()
    if not value:
        return ""
    if len(value) > MAX_EMAIL:
        raise _Refused("Email is too long.")
    try:
        validate_email(value)
    except ValidationError:
        raise _Refused("Email is not a valid address.")
    return value


def _id_or_none(data, key: str, label: str) -> int | None:
    raw = data.get(key)
    if raw in (None, ""):
        return None
    if isinstance(raw, bool) or not str(raw).strip().isdigit():
        raise _Refused(f"{label} must be a number.")
    return int(str(raw).strip())


def _employee(data) -> Employee | None:
    pk = _id_or_none(data, "employeeId", "employeeId")
    if pk is None:
        return None
    e = Employee.objects.filter(pk=pk).defer("photo_url").first()
    if e is None:
        raise _Refused("Employee not found.", "employee_not_found", 404)
    return e


def _branch(data) -> Branch | None:
    pk = _id_or_none(data, "branchId", "branchId")
    if pk is None:
        return None
    b = Branch.objects.filter(pk=pk).first()
    if b is None:
        raise _Refused("Branch not found.", "branch_not_found", 404)
    return b


def _flag(data, key: str) -> bool:
    value = data.get(key)
    if isinstance(value, bool):
        return value
    if value in (0, 1):
        return bool(value)
    if isinstance(value, str) and value.strip().lower() in ("true", "false", "1", "0"):
        return value.strip().lower() in ("true", "1")
    raise _Refused(f"{key} must be true or false.")


def _permissions(data, base: dict | None) -> dict:
    try:
        return clean_permissions(data.get("permissions"), base)
    except InvalidPermissions as e:
        raise _Refused(str(e), "no_access" if "at least one tab" in str(e) else "invalid")


def _where(a: VehicleAccount) -> str:
    return f"{a.username} ({a.name})"


def _body(request):
    return request.data if hasattr(request.data, "get") else {}


# ── list + add ────────────────────────────────────────────────────────────────


@api_view(["GET", "POST"])
@require_super_admin
def accounts_view(request: Request) -> Response:
    if request.method == "GET":
        qs = _accounts()
        params = request.query_params
        status = (params.get("status") or "").strip().lower()
        if status == "active":
            qs = qs.filter(is_active=True)
        elif status == "inactive":
            qs = qs.filter(is_active=False)
        elif status:
            return _Refused("status must be active or inactive.").response()
        branch = (params.get("branchId") or "").strip()
        if branch == "all":
            qs = qs.filter(branch__isnull=True)
        elif branch:
            if not branch.isdigit():
                return _Refused("branchId must be a number (or all).").response()
            qs = qs.filter(branch_id=int(branch))
        for term in (params.get("q") or "").split()[:4]:
            qs = qs.filter(
                Q(name__icontains=term)
                | Q(username__icontains=term)
                | Q(phone__icontains=term)
                | Q(email__icontains=term)
                | Q(employee__employee_code__icontains=term)
                | Q(employee__first_name__icontains=term)
            )
        rows = list(qs.order_by("name", "id"))
        extras = _extras([a.id for a in rows])
        return Response([account_json(a, extras.get(a.id)) for a in rows])

    data = _body(request)
    try:
        name = _name(data)
        username = _username(data)
        password = _password(data)
        phone, email = _phone(data), _email(data)
        employee, branch = _employee(data), _branch(data)
        is_active = _flag(data, "isActive") if "isActive" in data else True
        permissions = _permissions(data, None)
    except _Refused as e:
        return e.response()
    who = get_hr_display_name(request)
    now = timezone.now()
    a = VehicleAccount(
        name=name,
        username=username,
        phone=phone,
        email=email,
        employee=employee,
        branch=branch,
        is_active=is_active,
        permissions=permissions,
        created_by=who,
        updated_by=who,
        updated_at=now,
    )
    vpc.set_password(a, password)
    a.save()
    log_action(
        request,
        "create",
        AUDIT_MODULE,
        record_id=a.id,
        description=(
            f"Vehicle portal login: created {_where(a)} - {branch.name if branch else 'every branch'}, "
            f"{summary(permissions)}" + ("" if is_active else " (switched off)")
        )[:480],
        new_values={"username": a.username, "name": a.name, "branchId": a.branch_id, "permissions": permissions},
    )
    return Response(account_json(_account(a.id), {}), status=201)


# ── one login ─────────────────────────────────────────────────────────────────

# what a PATCH may change, as (body key, model attribute) for the audit entry (never the password)
_AUDITED = (
    ("name", "name"),
    ("username", "username"),
    ("phone", "phone"),
    ("email", "email"),
    ("employeeId", "employee_id"),
    ("branchId", "branch_id"),
    ("isActive", "is_active"),
    ("permissions", "permissions"),
)


def _apply(a: VehicleAccount, data) -> bool:
    """Write the body's changes onto `a` (not saved). Returns whether the password changed. Raises _Refused."""
    if "name" in data:
        a.name = _name(data)
    if "username" in data:
        a.username = _username(data, exclude_id=a.id)
    if "phone" in data:
        a.phone = _phone(data)
    if "email" in data:
        a.email = _email(data)
    if "employeeId" in data:
        a.employee = _employee(data)
    if "branchId" in data:
        a.branch = _branch(data)
    if "isActive" in data:
        a.is_active = _flag(data, "isActive")
    if "permissions" in data:
        a.permissions = _permissions(data, permissions_of(a))
    if data.get("password"):
        vpc.set_password(a, _password(data))
        return True
    return False


@api_view(["GET", "PATCH", "DELETE"])
@require_super_admin
def account_view(request: Request, pk: int) -> Response:
    a = _account(pk)
    if a is None:
        return _not_found()

    if request.method == "GET":
        now = timezone.now()
        sessions = vpc.live_sessions([a.id]).order_by("-last_seen_at", "-id")
        return Response({**account_json(a), "sessions": [_session_json(s, now) for s in sessions]})

    if request.method == "DELETE":
        return _delete(request, a)

    data = _body(request)
    before = {key: getattr(a, attr) for key, attr in _AUDITED}
    was_active = a.is_active
    try:
        password_changed = _apply(a, data)
    except _Refused as e:
        return e.response()
    after = {key: getattr(a, attr) for key, attr in _AUDITED}
    changed = [key for key, _attr in _AUDITED if before[key] != after[key]]
    a.updated_at = timezone.now()  # also ends a sign-in lock of the username
    a.updated_by = get_hr_display_name(request)
    fields = [("employee" if attr == "employee_id" else "branch" if attr == "branch_id" else attr)
              for key, attr in _AUDITED if key in changed]  # fmt: skip
    if password_changed:
        fields += ["password_hash", "password_encrypted"]
    a.save(update_fields=fields + ["updated_at", "updated_by"])

    signed_out = 0
    if was_active and not a.is_active:
        signed_out += vpc.revoke_sessions(a, VehicleSession.REVOKED_DEACTIVATED)
    if password_changed:
        signed_out += vpc.revoke_sessions(a, VehicleSession.REVOKED_PASSWORD_CHANGED)
    if "username" in changed:
        signed_out += vpc.revoke_sessions(a, VehicleSession.REVOKED_USERNAME_CHANGED)

    words = [k for k in changed if k != "isActive"] + (["password"] if password_changed else [])
    if was_active != a.is_active:
        verb = "switched on" if a.is_active else "switched off"
        description = f"Vehicle portal login: {verb} {_where(a)}" + (
            f"; also changed {', '.join(words)}" if words else ""
        )
    else:
        description = f"Vehicle portal login: changed {_where(a)}: {', '.join(words) if words else 'nothing'}"
    if signed_out:
        description += f" ({signed_out} signed-in {'browser' if signed_out == 1 else 'browsers'} signed out)"
    log_action(
        request,
        "update",
        AUDIT_MODULE,
        record_id=a.id,
        description=description[:480],
        old_values={k: before[k] for k in changed} or None,
        new_values=({k: after[k] for k in changed} | ({"password": "changed"} if password_changed else {})) or None,
    )
    return Response(account_json(_account(a.id)))


def _delete(request: Request, a: VehicleAccount) -> Response:
    """Never signed in: deleted. Signed in at least once: switched off instead (its sessions end, its history stays)."""
    ever = a.last_login_at is not None or VehicleSession.objects.filter(account=a).exists()
    if not ever:
        where, account_id = _where(a), a.id
        a.delete()
        log_action(
            request,
            "delete",
            AUDIT_MODULE,
            record_id=account_id,
            description=f"Vehicle portal login: deleted {where} (never signed in)",
        )
        return Response({"deleted": True, "deactivated": False})
    signed_out = 0
    if a.is_active:
        a.is_active = False
        a.updated_at = timezone.now()
        a.updated_by = get_hr_display_name(request)
        a.save(update_fields=["is_active", "updated_at", "updated_by"])
        signed_out = vpc.revoke_sessions(a, VehicleSession.REVOKED_DEACTIVATED)
        log_action(
            request,
            "update",
            AUDIT_MODULE,
            record_id=a.id,
            description=(
                f"Vehicle portal login: switched off {_where(a)} instead of deleting it (it has signed in before)"
                + (f" ({signed_out} signed out)" if signed_out else "")
            ),
            old_values={"isActive": True},
            new_values={"isActive": False},
        )
    return Response({"deleted": False, "deactivated": True, "signedOut": signed_out, "account": account_json(a)})


@api_view(["POST"])
@require_super_admin
def password_view(request: Request, pk: int) -> Response:
    a = _account(pk)
    if a is None:
        return _not_found()
    try:
        password = _password(_body(request))
    except _Refused as e:
        return e.response()
    vpc.set_password(a, password)
    a.updated_at = timezone.now()  # also ends a sign-in lock of the username
    a.updated_by = get_hr_display_name(request)
    a.save(update_fields=["password_hash", "password_encrypted", "updated_at", "updated_by"])
    signed_out = vpc.revoke_sessions(a, VehicleSession.REVOKED_PASSWORD_CHANGED)
    log_action(
        request,
        "update",
        AUDIT_MODULE,
        record_id=a.id,
        description=f"Vehicle portal login: reset the password of {_where(a)} ({signed_out} signed out)",
        new_values={"password": "changed"},
    )
    return Response({"account": account_json(a), "signedOut": signed_out})


@api_view(["POST"])
@require_super_admin
def reveal_password_view(request: Request, pk: int) -> Response:
    """The login's password, for the Super Admin. Every shown password is an audit entry "view_password" (the password
    itself is never logged); no readable copy -> 409 not_stored (fails closed)."""
    a = _account(pk)
    if a is None:
        return _not_found()
    password = vpc.reveal_password(a)
    if password is None:
        return Response(NOT_STORED, status=409)
    log_action(
        request,
        "view_password",
        AUDIT_MODULE,
        record_id=a.id,
        description=f"Vehicle portal login: viewed the password of {_where(a)}",
    )
    response = Response({"password": password})
    response["Cache-Control"] = "no-store"
    return response


@api_view(["POST"])
@require_super_admin
def sign_out_everywhere_view(request: Request, pk: int) -> Response:
    a = _account(pk)
    if a is None:
        return _not_found()
    count = vpc.revoke_sessions(a, VehicleSession.REVOKED_HR_SIGNED_OUT)
    log_action(
        request,
        "update",
        AUDIT_MODULE,
        record_id=a.id,
        description=f"Vehicle portal login: signed out every browser of {_where(a)} ({count} signed out)",
    )
    return Response({"signedOut": count})


@api_view(["GET"])
@require_super_admin
def sessions_view(request: Request, pk: int) -> Response:
    a = _account(pk)
    if a is None:
        return _not_found()
    now = timezone.now()
    open_only = (request.query_params.get("open") or "").lower() in ("1", "true", "yes")
    qs = vpc.live_sessions([a.id]) if open_only else VehicleSession.objects.filter(account=a)
    rows = list(qs.order_by("-created_at", "-id")[:MAX_SESSIONS])
    return Response({"items": [_session_json(s, now) for s in rows], "openCount": vpc.live_sessions([a.id]).count()})


@api_view(["GET"])
@require_super_admin
def login_history_view(request: Request, pk: int) -> Response:
    """The sign-in tries of the login's current username (rows are kept 30 days), newest first."""
    a = _account(pk)
    if a is None:
        return _not_found()
    try:
        page = max(1, int(request.query_params.get("page") or 1))
        size = max(1, min(MAX_PAGE_SIZE, int(request.query_params.get("pageSize") or DEFAULT_PAGE_SIZE)))
    except ValueError:
        return _Refused("page and pageSize must be numbers.").response()
    qs = VehicleLoginAttempt.objects.filter(username=vpc.normalize_username(a.username)).order_by("-created_at", "-id")
    total = qs.count()
    rows = qs[(page - 1) * size : page * size]
    items = [{"id": r.id, "at": _iso(r.created_at), "success": r.success, "ipAddress": r.ip_address} for r in rows]
    return Response({"items": items, "total": total, "page": page, "pageSize": size})
