"""
Company Vehicle portal credentials and sessions: the vehicle twin of gate_credentials.py (one sign-in at /vehicle-login
for every portal login; the username decides the account).

* Passwords. ``password_hash`` (bcrypt) is the only login check; ``password_encrypted`` keeps the same password
  Fernet-encrypted so Account Management can show it (POST vehicle-portal-accounts/<id>/reveal-password). Hashing and the
  Fernet key are gate_credentials' (hash_password / encrypt_password / decrypt_password / password_matches): one scheme
  for every device-style login, nothing copied. A copy that cannot be read (the secret changed) is "not stored": the
  reveal fails closed (409) and signing in still works.
* Sessions. A portal token is a 30-day JWT ``{"role": "vehicle_portal", "accountId", "accountName", "vsid"}`` whose
  ``vsid`` is the ``sid`` of one VehicleSession row, so one browser can be signed out (logout) or all of an account's
  (password reset, username change, switching it off, "Sign out everywhere"). The claim is deliberately not ``jti``
  (auth._authenticate reads any jti as an HR LoginSession), not ``gsid`` / ``rsid`` (a gate's / a desk's), and the role is
  never "hr": auth.require_hr / require_auth / every device decorator refuse it, so the token opens nothing but
  /api/vehicles/... (auth.require_hr_or_vehicle_portal) and /api/vehicle-portal/me|logout (auth.require_vehicle_portal).
* Sign-in attempts. Every attempt is a VehicleLoginAttempt row; 5 wrong tries for one username within 15 minutes lock it
  until the window passes (``retry_after`` says when) or until Account Management changes the login (every change stamps
  updated_at, and only the tries after that count). Counted, timed and pruned exactly like a gate's
  (gate_credentials.check_device_login: the try is written before the password check, an unknown username still costs one
  bcrypt check).

Nothing here prints or logs a password or a token.
"""

from __future__ import annotations

import math
import re
import uuid
from datetime import datetime
from datetime import timezone as dt_timezone

from django.utils import timezone

from ..audit_utils import _get_ip
from ..gate_credentials import (
    LOCKOUT_THRESHOLD,
    LOCKOUT_WINDOW,
    LOGIN_LOCKED,
    LOGIN_OK,
    LOGIN_SWITCHED_OFF,
    LOGIN_WRONG,
    REFRESH_BELOW,
    SIGNED_IN_WITHIN,
    TOKEN_LIFETIME,
    TOUCH_EVERY,
    check_device_login,
    decrypt_password,
    encrypt_password,
    hash_password,
    normalize_username,
    password_matches,
    token_expires_soon,
)
from ..jwt_utils import sign_token
from ..models import VehicleAccount, VehicleLoginAttempt, VehicleSession
from ..session_utils import parse_user_agent

__all__ = [
    "LOCKOUT_THRESHOLD",
    "LOCKOUT_WINDOW",
    "LOGIN_ERRORS",
    "LOGIN_LOCKED",
    "LOGIN_OK",
    "LOGIN_SWITCHED_OFF",
    "LOGIN_WRONG",
    "REFRESH_BELOW",
    "ROLE",
    "SESSION_CLAIM",
    "SIGNED_IN_WITHIN",
    "TOKEN_LIFETIME",
    "check_login",
    "end_session",
    "live_sessions",
    "login_locked_out",
    "normalize_username",
    "password_problem",
    "password_viewable",
    "renew_token",
    "retry_after",
    "reveal_password",
    "revoke_sessions",
    "session_for_token",
    "set_password",
    "start_session",
    "token_expires_soon",
    "touch_session",
    "username_problem",
]

ROLE = "vehicle_portal"
SESSION_CLAIM = "vsid"

USERNAME_RE = re.compile(r"[a-z0-9._-]{3,40}")
MIN_PASSWORD_LENGTH = 8
MAX_PASSWORD_LENGTH = 128

# check_login outcomes (the gate ones), with the status and the words the portal's sign-in shows for each
LOGIN_ERRORS: dict[str, tuple[int, str]] = {
    LOGIN_WRONG: (401, "Wrong username or password."),
    LOGIN_SWITCHED_OFF: (403, "This login is switched off. Ask HR to switch it on."),
    LOGIN_LOCKED: (429, "Too many wrong tries. Wait 15 minutes or ask HR to reset the password."),
}


# ── rules for a new username / password ──────────────────────────────────────


def username_problem(raw) -> tuple[str, str | None]:
    """(the username as stored: trimmed, lower case; the problem or None). 3-40 characters of a-z 0-9 . _ -"""
    value = raw.strip().lower() if isinstance(raw, str) else ""
    if not USERNAME_RE.fullmatch(value):
        return value, "Username must be 3-40 characters: letters a-z, digits 0-9, dot, underscore or hyphen."
    return value, None


def password_problem(raw) -> str | None:
    """None when `raw` may be a portal password: 8-128 characters with at least one letter and one digit."""
    if not isinstance(raw, str) or len(raw) < MIN_PASSWORD_LENGTH:
        return f"Password must be at least {MIN_PASSWORD_LENGTH} characters."
    if len(raw) > MAX_PASSWORD_LENGTH:
        return f"Password can be at most {MAX_PASSWORD_LENGTH} characters."
    if not re.search(r"[A-Za-z]", raw) or not re.search(r"\d", raw):
        return "Password must have at least one letter and one digit."
    return None


# ── passwords ────────────────────────────────────────────────────────────────


def set_password(account: VehicleAccount, raw: str, *, save: bool = False) -> None:
    """Set `raw` as the login's password: the bcrypt hash (the login check) and the encrypted copy (for View).

    Does NOT save unless `save=True` (then only those two columns) and never revokes sessions: a caller that changes an
    existing password calls revoke_sessions(account, VehicleSession.REVOKED_PASSWORD_CHANGED) itself."""
    account.password_hash = hash_password(raw)
    account.password_encrypted = encrypt_password(raw)
    if save:
        account.save(update_fields=["password_hash", "password_encrypted"])


def reveal_password(account: VehicleAccount) -> str | None:
    """The login's current password, or None when it cannot be shown (no copy, or the secret changed). The caller logs
    the view (log_action "view_password") and never logs the value."""
    return decrypt_password(account.password_encrypted)


def password_viewable(account: VehicleAccount) -> bool:
    """Whether the login has a stored copy to show (cheap: no decryption). For list payloads (`passwordViewable`)."""
    return bool(account.password_encrypted)


def check_password(account: VehicleAccount, raw: str) -> bool:
    return password_matches(account.password_hash, raw)


# ── sessions ─────────────────────────────────────────────────────────────────


def _token(account: VehicleAccount, session: VehicleSession) -> str:
    """The 30-day portal JWT for this session (the secret value: never print it)."""
    payload = {"role": ROLE, "accountId": account.id, "accountName": account.name, SESSION_CLAIM: session.sid}
    return sign_token(payload, expires_in=TOKEN_LIFETIME)


def new_session(account: VehicleAccount, request) -> VehicleSession:
    """A new open session for this login, labelled from the request's browser and address."""
    user_agent = (request.META.get("HTTP_USER_AGENT") or "")[:500]
    now = timezone.now()
    return VehicleSession.objects.create(
        account=account,
        sid=uuid.uuid4().hex,
        device_label=parse_user_agent(user_agent),
        user_agent=user_agent,
        ip_address=_get_ip(request),
        last_seen_at=now,
        expires_at=now + TOKEN_LIFETIME,
    )


def start_session(account: VehicleAccount, request) -> tuple[VehicleSession, str]:
    """After LOGIN_OK: open a session, stamp last_login_at, and return (session, token)."""
    session = new_session(account, request)
    account.last_login_at = timezone.now()
    account.save(update_fields=["last_login_at"])
    return session, _token(account, session)


def renew_token(account: VehicleAccount, session: VehicleSession) -> str:
    """A fresh 30-day token for the same session (GET vehicle-portal/me when fewer than 15 days are left); the session's
    expires_at moves with it."""
    token = _token(account, session)
    expires = timezone.now() + TOKEN_LIFETIME
    VehicleSession.objects.filter(pk=session.pk).update(expires_at=expires)
    session.expires_at = expires
    return token


def session_for_token(payload: dict, account: VehicleAccount) -> VehicleSession | None:
    """The open session a token's `vsid` names, when it belongs to `account`; None when it is missing, revoked or another
    login's (the caller then refuses the request)."""
    sid = payload.get(SESSION_CLAIM)
    if not sid or not isinstance(sid, str):
        return None
    return VehicleSession.objects.filter(sid=sid, account=account, revoked_at__isnull=True).first()


def touch_session(session: VehicleSession) -> None:
    """Stamp last_seen_at, at most once a minute (an UPDATE of that one column)."""
    now = timezone.now()
    if session.last_seen_at is None or now - session.last_seen_at >= TOUCH_EVERY:
        VehicleSession.objects.filter(pk=session.pk).update(last_seen_at=now)
        session.last_seen_at = now


def end_session(session: VehicleSession, reason: str = VehicleSession.REVOKED_LOGOUT) -> bool:
    """Revoke one session (the portal's Logout). False when it was already ended."""
    now = timezone.now()
    changed = VehicleSession.objects.filter(pk=session.pk, revoked_at__isnull=True).update(
        revoked_at=now, revoked_reason=reason
    )
    if changed:
        session.revoked_at, session.revoked_reason = now, reason
    return bool(changed)


def revoke_sessions(account: VehicleAccount, reason: str) -> int:
    """Revoke every open session of the login; returns how many were open. `reason` is a VehicleSession.REVOKED_*."""
    return VehicleSession.objects.filter(account=account, revoked_at__isnull=True).update(
        revoked_at=timezone.now(), revoked_reason=reason
    )


def live_sessions(account_ids=None):
    """Sessions whose token can still be in use: not revoked and not past expires_at (of these logins when given)."""
    qs = VehicleSession.objects.filter(revoked_at__isnull=True, expires_at__gt=timezone.now())
    if account_ids is not None:
        qs = qs.filter(account_id__in=list(account_ids))
    return qs


# ── sign-in attempts ─────────────────────────────────────────────────────────


def _account_by_username(name: str) -> VehicleAccount | None:
    return VehicleAccount.objects.select_related("branch").filter(username__iexact=name).first() if name else None


def _recent_attempts(name: str, account: VehicleAccount | None):
    """The last LOCKOUT_THRESHOLD tries of `name` that count for the lock: within LOCKOUT_WINDOW and after the login's
    last change (updated_at), newest first, as (success, created_at)."""
    since = timezone.now() - LOCKOUT_WINDOW
    if account is not None and account.updated_at and account.updated_at > since:
        since = account.updated_at
    return list(
        VehicleLoginAttempt.objects.filter(username=name, created_at__gte=since)
        .order_by("-created_at", "-id")
        .values_list("success", "created_at")[:LOCKOUT_THRESHOLD]
    )


def login_locked_out(username, account: VehicleAccount | None = None) -> bool:
    """True when the last LOCKOUT_THRESHOLD attempts for this username within LOCKOUT_WINDOW were all wrong. A correct
    sign-in in between ends the lock, and so does any Account Management change to the login after the tries (its
    updated_at). `account`: the login of that username when the caller has it (looked up otherwise)."""
    name = normalize_username(username)
    if not name:
        return False
    account = account if account is not None else _account_by_username(name)
    recent = _recent_attempts(name, account)
    return len(recent) >= LOCKOUT_THRESHOLD and not any(success for success, _at in recent)


def retry_after(username) -> int:
    """Whole seconds until a locked username may try again (the oldest of the wrong tries that lock it leaves the
    window); at least 1. 0 when it is not locked."""
    name = normalize_username(username)
    account = _account_by_username(name)
    if not login_locked_out(name, account):
        return 0
    oldest = _recent_attempts(name, account)[-1][1]
    return max(1, math.ceil((oldest + LOCKOUT_WINDOW - timezone.now()).total_seconds()))


def check_login(request, username, password) -> tuple[VehicleAccount | None, str]:
    """The whole sign-in decision (POST vehicle-portal/login).

    Returns (account, LOGIN_OK) or (None | account, one of LOGIN_WRONG / LOGIN_SWITCHED_OFF / LOGIN_LOCKED); LOGIN_ERRORS
    has the status and words for each. Records the attempt (not while locked, and not for an empty username) the way a
    gate's is (gate_credentials.check_device_login). Starts no session: call start_session."""
    return check_device_login(
        request,
        username,
        password,
        find=_account_by_username,
        attempts=VehicleLoginAttempt,
        locked_out=login_locked_out,
        password_ok=check_password,
    )


def expires_at_iso(payload: dict) -> str | None:
    """The token's exp as ISO 8601 (UTC), or None."""
    exp = payload.get("exp")
    if not isinstance(exp, (int, float)):
        return None
    return datetime.fromtimestamp(exp, tz=dt_timezone.utc).isoformat()
