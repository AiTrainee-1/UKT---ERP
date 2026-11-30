from functools import wraps

from django.db.models import Q

from rest_framework.request import Request
from rest_framework.response import Response

from .jwt_utils import verify_token


def get_bearer_token(request: Request) -> str | None:
    auth = request.headers.get("Authorization", "")
    if auth.startswith("Bearer "):
        return auth[7:]
    return None


def _authenticate(view_func, allowed_roles: tuple[str, ...]):
    """Shared token check. Tokens are all signed with one secret, so a valid
    signature alone proves nothing about *what kind* of token it is: QR passes
    ("tea_break", "outpass_pass", "outpass_return") and kiosk devices carry
    their own roles. Each decorator therefore names the roles it accepts, and
    anything else is a 403 -otherwise a photographed tea-break QR would work as
    a login for every endpoint guarded by require_auth."""

    @wraps(view_func)
    def wrapper(request: Request, *args, **kwargs):
        token = get_bearer_token(request)
        if not token:
            return Response({"error": "Unauthorized"}, status=401)
        try:
            request.jwt_user = verify_token(token)
        except Exception:
            return Response({"error": "Invalid or expired token"}, status=401)

        if request.jwt_user.get("role") not in allowed_roles:
            return Response({"error": "This token cannot be used here"}, status=403)

        # LoginSession revocation check -the JWT itself is stateless and
        # stays "valid" for its full 12h lifetime, so a Login Devices revoke
        # (or self logout) has to be enforced here via a live DB check, same
        # pattern require_super_admin already uses for is_active/is_super_admin.
        # Only HR tokens carry a jti (see hr_login in views.py) -employee
        # tokens never set one, so this is a no-op on the employee/mobile path.
        jti = request.jwt_user.get("jti")
        # An employee's mobile-app session (employee_sessions.py): its own table, ended by sign-out or by HR.
        from . import employee_sessions

        if jti and employee_sessions.is_employee_session(request.jwt_user):
            refused = employee_sessions.check(request.jwt_user)
            if refused:
                return Response({"error": refused}, status=401)
        elif jti:
            from django.utils import timezone

            from .models import LoginSession

            session = LoginSession.objects.filter(jti=jti).first()
            if session is None or session.revoked_at is not None:
                return Response({"error": "Session revoked"}, status=401)
            now = timezone.now()
            if (now - session.last_seen_at).total_seconds() > 60:
                session.last_seen_at = now
                session.save(update_fields=["last_seen_at"])

        return view_func(request, *args, **kwargs)

    return wrapper


def require_auth(view_func):
    """Any logged-in HR user or employee -and nothing else (see _authenticate)."""
    return _authenticate(view_func, ("hr", "employee"))


def _role_only(role: str):
    def decorator(view_func):
        return _authenticate(view_func, (role,))

    return decorator


def require_hr(view_func):
    @wraps(view_func)
    @require_auth
    def wrapper(request: Request, *args, **kwargs):
        if request.jwt_user.get("role") != "hr":
            return Response({"error": "HR access required"}, status=403)
        return view_func(request, *args, **kwargs)

    return wrapper


def require_gate_device(view_func):
    """Gates the gate-scanner kiosk endpoints (gate_scanner_views.py::gate_scan).

    Unlike require_hr, this also live-checks GateDevice.is_active on every
    request rather than relying on token expiry -a kiosk token is meant to
    stay valid for a long time, so HR deactivating a gate (lost/stolen
    device, decommissioned gate) needs to take effect on the very next
    request, not whenever the JWT happens to expire.

    The token must carry a `gsid` claim (gate monitor sign-ins, 30 days, see
    gate_credentials.py) naming an open GateSession of that gate, so logout /
    password reset / "Sign out everywhere" end it at once; the session's
    last_seen_at is touched at most once a minute. A token without gsid (the
    24 h kind issued before 18 Nov 2026) cannot be ended by HR, so since
    19 Nov 2026 it is refused like an ended session (401 session_ended: the
    console then shows its sign-in page). Sets request.gate_device and
    request.gate_session.
    """
    @wraps(view_func)
    @_role_only("gate_device")
    def wrapper(request: Request, *args, **kwargs):
        from .models import GateDevice

        device = GateDevice.objects.filter(id=request.jwt_user.get("deviceId"), is_active=True).first()
        if device is None:
            return Response({"error": "This gate's access has been revoked", "code": "gate_revoked"}, status=403)
        from .gate_credentials import session_for_token, touch_session

        # a token without gsid (before 18 Nov 2026) names no session: session_for_token gives None, so it is refused too
        session = session_for_token(request.jwt_user, device)
        if session is None:
            return Response(
                {"error": "This gate's sign-in has ended. Sign in again.", "code": "session_ended"}, status=401
            )
        touch_session(session)
        request.gate_device = device
        request.gate_session = session
        return view_func(request, *args, **kwargs)

    return wrapper


def require_reception_device(view_func):
    """Gates the Reception dashboard endpoints (reception_views.py) -same
    shape as require_gate_device above, just for ReceptionDevice instead of
    GateDevice: a live is_active check on every request, so HR revoking a
    Reception login takes effect on the very next request.

    The token must carry an `rsid` claim (the shared /reception-login
    sign-in, 30 days, see reception_credentials.py) naming an open
    ReceptionSession of that desk, so logout / password reset / "Sign out
    everywhere" end it at once; last_seen_at is touched at most once a
    minute. A token without rsid (the 24 h kind issued before 18 Nov 2026)
    cannot be ended by HR, so since 19 Nov 2026 it is refused like an ended
    session (401 session_ended). Sets request.reception_device and
    request.reception_session."""
    @wraps(view_func)
    @_role_only("reception_device")
    def wrapper(request: Request, *args, **kwargs):
        from .models import ReceptionDevice

        device = (
            ReceptionDevice.objects.select_related("branch")
            .filter(id=request.jwt_user.get("deviceId"), is_active=True)
            .first()
        )
        if device is None:
            return Response({"error": "This desk's access has been revoked", "code": "desk_revoked"}, status=403)
        from .reception_credentials import session_for_token, touch_session

        # a token without rsid (before 18 Nov 2026) names no session: session_for_token gives None, so it is refused too
        session = session_for_token(request.jwt_user, device)
        if session is None:
            return Response(
                {"error": "This desk's sign-in has ended. Sign in again.", "code": "session_ended"}, status=401
            )
        touch_session(session)
        request.reception_device = device
        request.reception_session = session
        return view_func(request, *args, **kwargs)

    return wrapper


def _set_branch_scope(request, branch_id) -> None:
    """request.hr_branch_id (branch_scope.get_branch_scope) on the DRF request and the Django request under it, so every
    branch-scoped query of the view sees it whichever of the two it is handed."""
    request.hr_branch_id = branch_id
    inner = getattr(request, "_request", None)
    if inner is not None:
        inner.hr_branch_id = branch_id


def require_vehicle_portal(view_func):
    """Gates the Company Vehicle portal's own endpoints (vehicle_portal/views.py: me, logout), and is the portal half of
    require_hr_or_vehicle_portal below. The same shape as require_gate_device:

    * the token's role must be "vehicle_portal" (any other is 403 "This token cannot be used here");
    * the VehicleAccount of its accountId must exist and be switched on, live-checked on every request, so Account
      Management switching it off takes effect at once (401 code "account_revoked": a gate's "gate_revoked", but 401 like
      a disabled HR account, so the portal simply shows its sign-in page);
    * its `vsid` claim must name an open VehicleSession of that account (401 code "session_ended" otherwise: logout,
      password reset, username change, switching it off and "Sign out everywhere" end sessions); last_seen_at is touched
      at most once a minute.

    Sets request.vehicle_account, request.vehicle_session, request.hr_branch_id = the account's branch (None = every
    branch: branch_scope.get_branch_scope, so the vehicle module's own branch scope applies) and request.jwt_user["name"]
    = "<account name> (vehicle portal)", which is what get_hr_display_name / the audit log / every created_by, updated_by
    and activity line then show."""

    @wraps(view_func)
    @_role_only("vehicle_portal")
    def wrapper(request: Request, *args, **kwargs):
        from .models import VehicleAccount
        from .vehicle_portal.credentials import session_for_token, touch_session

        account = (
            VehicleAccount.objects.select_related("branch", "employee")
            .filter(id=request.jwt_user.get("accountId"))
            .first()
        )
        if account is None or not account.is_active:
            return Response(
                {"error": "This login has been switched off. Ask HR to switch it on.", "code": "account_revoked"},
                status=401,
            )
        session = session_for_token(request.jwt_user, account)
        if session is None:
            return Response({"error": "This sign-in has ended. Sign in again.", "code": "session_ended"}, status=401)
        touch_session(session)
        request.vehicle_account = account
        request.vehicle_session = session
        _set_branch_scope(request, account.branch_id)
        request.jwt_user["name"] = f"{account.name} (vehicle portal)"
        return view_func(request, *args, **kwargs)

    return wrapper


def _token_role(request: Request) -> str | None:
    """The role of the request's bearer token, or None when there is none or it does not verify."""
    token = get_bearer_token(request)
    if not token:
        return None
    try:
        return verify_token(token).get("role")
    except Exception:
        return None


def require_hr_or_vehicle_portal(view_func):
    """Every /api/vehicles/... view (Company Vehicle): an HR token OR a Company Vehicle portal token.

    * Anything but a portal token goes through require_hr exactly as before (and HrPermissionMiddleware has already
      applied the vehicles.* keys and the HR user's branch), so HR behaves as it always did.
    * A portal token goes through require_vehicle_portal (the account switched on, its session open, its branch on the
      request), then the account's OWN permissions for the tab of the path (vehicle_portal/access.refusal: hidden -> 403,
      view -> reads only, edit -> everything). The HR permission middleware never looks at a portal token (role != "hr").
    """
    hr_view = require_hr(view_func)

    @require_vehicle_portal
    def portal_view(request: Request, *args, **kwargs):
        from .vehicle_portal.access import refusal

        refused = refusal(request, request.vehicle_account)
        if refused is not None:
            return refused
        return view_func(request, *args, **kwargs)

    @wraps(view_func)
    def wrapper(request: Request, *args, **kwargs):
        if _token_role(request) == "vehicle_portal":
            return portal_view(request, *args, **kwargs)
        return hr_view(request, *args, **kwargs)

    return wrapper


def is_master_admin(hr_user) -> bool:
    """Is this the ONE designated admin account?

    Deliberately narrower than `is_super_admin`: several people can be super
    admins, but only the account named by ADMIN_USERNAME in .env -the same
    account apps.py bootstraps -may reach Account Management → Master. That
    page can hide accounts from every other admin, so "any super admin" would
    make hiding purely cosmetic between them.

    Fails CLOSED when ADMIN_USERNAME is unset: no master admin exists rather
    than silently widening to all super admins. The 403 says so explicitly.

    Matched case-insensitively to agree with the bootstrap in apps.py, which
    looks the account up with username__iexact.
    """
    from django.conf import settings

    admin_username = (getattr(settings, "ADMIN_USERNAME", "") or "").strip()
    if not admin_username or hr_user is None:
        return False
    return (
        hr_user.is_active
        and hr_user.is_super_admin
        and hr_user.username.strip().lower() == admin_username.lower()
    )


def require_master_admin(view_func):
    """Restrict a view to the single ADMIN_USERNAME account -see is_master_admin."""

    @wraps(view_func)
    @require_hr
    def wrapper(request: Request, *args, **kwargs):
        from django.conf import settings

        from .models import HRUser

        hr_user = HRUser.objects.filter(id=request.jwt_user.get("hrUserId")).first()
        if not is_master_admin(hr_user):
            if not (getattr(settings, "ADMIN_USERNAME", "") or "").strip():
                return Response(
                    {"error": "No master admin is configured -set ADMIN_USERNAME in .env"},
                    status=403,
                )
            return Response({"error": "Master administrator access required"}, status=403)
        return view_func(request, *args, **kwargs)

    return wrapper


def require_super_admin(view_func):
    """
    Gates the Account Management endpoints (roles, hr-users) -the control
    plane for the whole RBAC system. Deliberately separate from the generic
    per-module hidden/view/edit permissions enforced in permission_middleware.py:
    a regular role can never be configured to grant access here, only
    HRUser.is_super_admin can.
    """
    @wraps(view_func)
    @require_hr
    def wrapper(request: Request, *args, **kwargs):
        from .models import HRUser

        hr_user_id = request.jwt_user.get("hrUserId")
        is_admin = (
            hr_user_id is not None
            and HRUser.objects.filter(id=hr_user_id, is_active=True, is_super_admin=True).exists()
        )
        if not is_admin:
            return Response({"error": "Administrator access required"}, status=403)
        return view_func(request, *args, **kwargs)

    return wrapper


def require_super_admin_or_md(view_func):
    """Like require_super_admin, and the Managing Director too: for the few read-only figures that a page the MD portal
    copies from the HR portal shows (the Dashboard's activity counts). Nothing that changes anything uses this."""

    @wraps(view_func)
    @require_hr
    def wrapper(request: Request, *args, **kwargs):
        from .models import HRUser

        hr_user_id = request.jwt_user.get("hrUserId")
        allowed = (
            hr_user_id is not None
            and HRUser.objects.filter(id=hr_user_id, is_active=True).filter(Q(is_super_admin=True) | Q(is_md=True)).exists()
        )
        if not allowed:
            return Response({"error": "Administrator access required"}, status=403)
        return view_func(request, *args, **kwargs)

    return wrapper


def is_md(hr_user) -> bool:
    """Is this THE Managing Director account (an active HRUser flagged is_md)?

    A separate identity from super admin, on purpose: a super administrator
    configures the system and is never the MD (see hr_user_views._set_md),
    and the MD gets the executive portal only, not the control plane."""
    return bool(hr_user is not None and hr_user.is_active and hr_user.is_md)


def require_md(view_func):
    """Restrict a view to the Managing Director account: every /api/md/* endpoint.

    Looks the account up in the DATABASE on every request (never trusts a token
    claim), so taking the MD flag away, disabling the account or reassigning the
    role of MD to someone else takes effect on the very next request. A super
    administrator, an HR user with every permission and an employee token are
    all refused: this is the one gate to the executive data, and the permission
    middleware does not cover these paths (it only guards modules it maps), so
    every view under md/ must carry this decorator; tests_md_identity walks the
    URL table to prove none is missing. The account is left on request.md_user.
    """

    @wraps(view_func)
    @require_hr
    def wrapper(request: Request, *args, **kwargs):
        from .models import HRUser

        hr_user_id = request.jwt_user.get("hrUserId")
        md = HRUser.objects.filter(id=hr_user_id, is_active=True, is_md=True).first() if hr_user_id is not None else None
        if md is None:
            return Response({"error": "Managing Director access required"}, status=403)
        request.md_user = md
        return view_func(request, *args, **kwargs)

    return wrapper


def require_portal_key(view_func):
    """
    Gates the read-only /api/co-portal/* endpoints the Co HRMS Portal (a
    separate application, separate database) pulls from on a schedule.

    Not JWT-based -there's no human login on the other end, just a scheduled
    background job -so this checks a static shared secret instead, the same
    shape attendance_views.py's biometric_punch check already uses for its
    own non-human caller (a device): a fixed header, compared against a
    server-side .env value, failing closed if that value is unset.
    """
    @wraps(view_func)
    def wrapper(request: Request, *args, **kwargs):
        from django.conf import settings

        expected = getattr(settings, "CO_PORTAL_API_KEY", "")
        if not expected:
            return Response({"error": "CO_PORTAL_API_KEY is not configured on the server"}, status=500)
        if request.headers.get("X-Portal-Key") != expected:
            return Response({"error": "Unauthorized"}, status=401)
        return view_func(request, *args, **kwargs)

    return wrapper


def get_token_employee_id(request: Request) -> int | None:
    """If the logged-in user is an employee, return their employeeId from the JWT. HR returns None."""
    user = getattr(request, "jwt_user", {})
    if user.get("role") == "employee":
        return user.get("employeeId")
    return None


def is_hr(request: Request) -> bool:
    return getattr(request, "jwt_user", {}).get("role") == "hr"


def get_hr_display_name(request: Request) -> str:
    """
    Real name of the logged-in HR user, for attribution fields like
    reviewed_by/approved_by/requested_by. hr_login() already embeds
    `"name": account.full_name or account.username` into the JWT payload
    (views.py), and require_auth decodes it back onto request.jwt_user on
    every authenticated call -so this is always available on any
    @require_hr view without a fresh DB lookup. Falls back to the literal
    "HR" only if somehow absent (e.g. a still-valid token issued before
    this field existed).
    """
    return getattr(request, "jwt_user", {}).get("name") or "HR"
