"""Secure external links (the joining candidate's onboarding portal, a leaving employee's offboarding / exit clearance) for
people with no HRMS login.

    issue_link(purpose, ref_type, ref_id, email, *, created_by, days=None) -> (link, raw token)
                         a fresh link (the record's older links of the same purpose are revoked); only the token's
                         SHA-256 is stored and the raw token is only ever e-mailed / shown once
    link_for(token, purpose, touch=False)   404 link_invalid, 410 link_revoked / link_expired
    send_otp(link, request)                 a 6-digit code to link.email (portal_otp), at most once a minute (429 otp_wait)
    verify_otp(link, code, request)         -> (session, raw session): wrong 400 otp_wrong (attemptsLeft), too many 423
                                            otp_locked (ask for a new code), expired 400 otp_expired
    session_for(request, link)              the X-Portal-Session header: 401 session_required / session_expired
    revoke(ref_type, ref_id, purpose)       closes the record's links and their sessions
    public_url(request, purpose, token)     <frontend>/<route>/<token>

The code is kept as an HMAC (keyed with the server's SECRET_KEY and the link), single-use, expiring after Settings ->
Automation's `otp_minutes`; Settings also sets the link's lifetime (`portal_link_days`), the wrong-code limit
(`otp_max_attempts`) and the session's lifetime (`session_hours`, never past the link's own expiry). The public views add a
per-address-and-link request budget (throttle()).
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import secrets
from datetime import timedelta

from django.conf import settings as dj_settings
from django.core.cache import cache
from django.db import transaction
from django.db.models import F
from django.utils import timezone

from .. import email_service
from . import activity
from .errors import HrAutomationError

logger = logging.getLogger(__name__)

# settlement_review (additive, Phase 3): an external Accounts / Auditor / Management reviewer of a full & final settlement
PURPOSES = ("onboarding", "offboarding", "exit_clearance", "settlement_review", "test")
ROUTES = {
    "onboarding": "/onboarding",
    "offboarding": "/offboarding",
    "exit_clearance": "/exit-clearance",
    "settlement_review": "/settlement-review",
    "test": "/portal-test",
}
# which HR Automation module a purpose's activity and emails belong to
MODULE_OF = {
    "onboarding": "onboarding",
    "offboarding": "offboarding",
    "exit_clearance": "offboarding",
    "settlement_review": "offboarding",
    "test": "other",
}
OTP_RESEND_SECONDS = 60
OTP_LENGTH = 6
LINK_DAYS = (1, 60)
SESSION_HEADER = "X-Portal-Session"


def _now():
    return timezone.now()


def _hash(token: str) -> str:
    return hashlib.sha256(str(token or "").encode("utf-8")).hexdigest()


def _otp_hash(link, code: str) -> str:
    key = str(dj_settings.SECRET_KEY or "portal").encode("utf-8")
    return hmac.new(key, f"portal-otp:{link.pk}:{code}".encode(), hashlib.sha256).hexdigest()


def _settings():
    from ..models import HrAutomationSettings

    return HrAutomationSettings.get()


def client_ip(request) -> str:
    forwarded = (request.META.get("HTTP_X_FORWARDED_FOR") or "").split(",")
    if forwarded and forwarded[-1].strip():
        return forwarded[-1].strip()[:64]
    return (request.META.get("REMOTE_ADDR") or "")[:64]


def mask_email(email: str) -> str:
    """a***n@gmail.com: enough for the person to recognise their address."""
    local, _, domain = str(email or "").partition("@")
    if not domain:
        return "***"
    if len(local) <= 1:
        return f"{local}***@{domain}"
    return f"{local[0]}***{local[-1]}@{domain}"


# ─────────────────────────── links ───────────────────────────


def issue_link(purpose, ref_type, ref_id, email, *, created_by, days=None, max_days=None):
    """A fresh link for the record (its earlier links of this purpose are revoked, with their sessions). Returns
    (link, raw token): the token is never stored, only its SHA-256. `max_days` (additive, Phase 3) lets a module allow a
    longer life than LINK_DAYS (a former employee's exit portal stays open for months after the last working day)."""
    from ..models import PortalLink
    from .mail import clean_addresses

    if purpose not in PURPOSES:
        raise HrAutomationError("Unknown portal.", "purpose")
    addresses = clean_addresses(email, "email", required=True)
    row = _settings()
    lo, hi = LINK_DAYS
    hi = max(hi, int(max_days or 0))
    days = max(lo, min(hi, int(days or row.portal_link_days or 7)))
    with transaction.atomic():
        revoke(ref_type, ref_id, purpose)
        token = secrets.token_urlsafe(32)
        link = PortalLink.objects.create(
            purpose=purpose,
            ref_type=ref_type or "",
            ref_id=ref_id,
            email=addresses[0],
            token_hash=_hash(token),
            created_by=created_by or "",
            expires_at=_now() + timedelta(days=days),
        )
    activity.log(
        MODULE_OF[purpose],
        ref_type,
        ref_id,
        "portal_link_issued",
        f"Portal link issued to {addresses[0]}",
        actor_type="hr" if created_by else "system",
        actor_name=created_by or "",
        data={"linkId": link.pk, "purpose": purpose, "expiresAt": link.expires_at.isoformat()},
    )
    return link, token


def link_for(token, purpose, touch: bool = False):
    """The link behind a token, refusing an unknown one (404 link_invalid), one replaced or closed (410 link_revoked) and
    an expired one (410 link_expired). `touch` counts the visit."""
    from ..models import PortalLink

    token = str(token or "").strip()
    link = PortalLink.objects.filter(token_hash=_hash(token)).first() if 20 <= len(token) <= 200 else None
    if link is None or link.purpose != purpose:
        raise HrAutomationError("This link is not valid.", "link_invalid", 404)
    if link.revoked_at is not None:
        raise HrAutomationError(
            "This link was replaced by a newer one or closed by HR. Please use the latest email.", "link_revoked", 410
        )
    if link.expires_at <= _now():
        raise HrAutomationError("This link has expired. Please ask HR to send a new one.", "link_expired", 410)
    if touch:
        now = _now()
        PortalLink.objects.filter(pk=link.pk).update(
            open_count=F("open_count") + 1, last_opened_at=now, first_opened_at=link.first_opened_at or now
        )
        if link.first_opened_at is None:
            activity.log(
                MODULE_OF.get(link.purpose, "other"),
                link.ref_type,
                link.ref_id,
                "portal_opened",
                "Portal link opened for the first time",
                actor_type=_visitor(link),
                data={"linkId": link.pk},
            )
    return link


def revoke(ref_type, ref_id, purpose) -> int:
    """Close the record's open links of `purpose` and their sessions. Returns how many links."""
    from ..models import PortalLink, PortalSession

    now = _now()
    ids = list(
        PortalLink.objects.filter(
            purpose=purpose, ref_type=ref_type or "", ref_id=ref_id, revoked_at__isnull=True
        ).values_list("id", flat=True)
    )
    if ids:
        PortalLink.objects.filter(id__in=ids).update(revoked_at=now)
        PortalSession.objects.filter(link_id__in=ids, revoked_at__isnull=True).update(revoked_at=now)
    return len(ids)


def public_url(request, purpose, token) -> str:
    from ..settlement_automation.service import public_origin

    return f"{public_origin(request)}{ROUTES[purpose]}/{token}"


def _visitor(link) -> str:
    if link.purpose in ("exit_clearance", "settlement_review"):  # a department / reviewer, not the employee (Phase 3)
        return "department"
    return "candidate" if link.purpose == "onboarding" else "employee" if link.purpose != "test" else "system"


# ─────────────────────────── the one-time code ───────────────────────────


def send_otp(link, request) -> dict:
    """E-mail a new 6-digit code to the link's address. At most once every OTP_RESEND_SECONDS (429 otp_wait). A new code
    replaces the old one and resets the wrong-code count. Returns {sent, resendInSeconds, expiresInMinutes}."""
    from ..models import PayrollSettings, PortalLink

    row = _settings()
    minutes = max(1, int(row.otp_minutes or 10))
    now = _now()
    with transaction.atomic():
        locked = PortalLink.objects.select_for_update().get(pk=link.pk)
        if locked.otp_sent_at and (now - locked.otp_sent_at).total_seconds() < OTP_RESEND_SECONDS:
            wait = OTP_RESEND_SECONDS - int((now - locked.otp_sent_at).total_seconds())
            raise HrAutomationError(
                f"A code was just sent. You can ask for a new one in {wait} seconds.",
                "otp_wait",
                429,
                retryAfterSeconds=wait,
                resendInSeconds=wait,
            )
        code = f"{secrets.randbelow(10**OTP_LENGTH):0{OTP_LENGTH}d}"
        locked.otp_hash = _otp_hash(locked, code)
        locked.otp_expires_at = now + timedelta(minutes=minutes)
        locked.otp_sent_at = now
        locked.otp_attempts = 0
        locked.save(update_fields=["otp_hash", "otp_expires_at", "otp_sent_at", "otp_attempts"])

    log = email_service.send_email(
        "portal_otp",
        to_email=link.email,
        params={"code": code, "minutes": str(minutes)},
        ps=PayrollSettings.get(),
        related_module=MODULE_OF.get(link.purpose, "other"),
        ref_type="portal_link",
        ref_id=link.pk,
    )
    _mask_code_in_log(log, code)
    reply = {"sent": True, "resendInSeconds": OTP_RESEND_SECONDS, "expiresInMinutes": minutes}
    if log is not None and log.status == email_service.EMAIL_SENT:
        return reply
    reason = (log.error_message if log is not None else "") or "The email could not be sent."
    if dj_settings.DEBUG and not email_service.sending_allowed():
        # A development machine never emails (EMAIL_ALLOW_SENDING): the code goes to the server console instead, so the
        # portal can still be tried. Never on a server (DEBUG off).
        logger.warning("Portal code for link %s (%s, not emailed: %s): %s", link.pk, link.email, reason, code)
        return {**reply, "devNote": "Email sending is off on this development machine: the code is in the server log."}
    raise HrAutomationError(f"We could not send the code: {reason}", "otp_not_sent", 502)


def _mask_code_in_log(log, code: str) -> None:
    """The stored copy of the code email never shows the code (HR reads the log; the code is the visitor's key)."""
    from ..models import EmailMessageLog

    if log is None or not code:
        return
    EmailMessageLog.objects.filter(pk=log.pk).update(
        message_text=(log.message_text or "").replace(code, "••••••"),
        message_html=(log.message_html or "").replace(code, "••••••"),
    )


def verify_otp(link, code, request):
    """Check the code; the right one opens a session: (session, raw session). Wrong: 400 otp_wrong {attemptsLeft};
    the limit reached: 423 otp_locked (only a new code helps); expired: 400 otp_expired; none sent: 400 otp_required."""
    from ..models import PortalLink, PortalSession

    row = _settings()
    limit = max(1, int(row.otp_max_attempts or 5))
    code = "".join(ch for ch in str(code or "") if ch.isdigit())
    now = _now()
    with transaction.atomic():
        locked = PortalLink.objects.select_for_update().get(pk=link.pk)
        if not locked.otp_hash:
            raise HrAutomationError("Ask for a code first.", "otp_required", 400)
        if locked.otp_attempts >= limit:
            raise HrAutomationError(
                "Too many wrong codes. Ask for a new code to try again.", "otp_locked", 423, attemptsLeft=0
            )
        if locked.otp_expires_at is None or locked.otp_expires_at <= now:
            raise HrAutomationError("This code has expired. Ask for a new one.", "otp_expired", 400)
        if len(code) != OTP_LENGTH or not hmac.compare_digest(locked.otp_hash, _otp_hash(locked, code)):
            locked.otp_attempts += 1
            locked.save(update_fields=["otp_attempts"])
            left = max(0, limit - locked.otp_attempts)
            if left == 0:
                wrong = HrAutomationError(
                    "Too many wrong codes. Ask for a new code to try again.", "otp_locked", 423, attemptsLeft=0
                )
            else:
                wrong = HrAutomationError(
                    f"That code is not right. {left} attempt{'s' if left != 1 else ''} left.",
                    "otp_wrong",
                    400,
                    attemptsLeft=left,
                )
        else:
            wrong = None
            locked.otp_hash = ""  # single use
            locked.otp_attempts = 0
            locked.otp_verified_at = now
            locked.save(update_fields=["otp_hash", "otp_attempts", "otp_verified_at"])
            raw = secrets.token_urlsafe(32)
            hours = max(1, int(row.session_hours or 12))
            session = PortalSession.objects.create(
                link=locked,
                session_hash=_hash(raw),
                expires_at=min(now + timedelta(hours=hours), locked.expires_at),
                last_seen_at=now,
                ip=client_ip(request),
                user_agent=(request.META.get("HTTP_USER_AGENT") or "")[:300],
            )
    if wrong is not None:  # raised outside the transaction, so the wrong-code count is kept
        raise wrong
    activity.log(
        MODULE_OF.get(link.purpose, "other"),
        link.ref_type,
        link.ref_id,
        "portal_verified",
        "Portal opened with the emailed code",
        actor_type=_visitor(link),
        data={"linkId": link.pk, "sessionId": session.pk},
    )
    return session, raw


# ─────────────────────────── sessions ───────────────────────────


def find_session(request, link):
    """The live session the request carries for this link, or None (no header, unknown, revoked or expired)."""
    from ..models import PortalSession

    raw = (request.headers.get(SESSION_HEADER) or "").strip()
    if not raw or len(raw) > 200:
        return None
    session = PortalSession.objects.filter(session_hash=_hash(raw), link=link, revoked_at__isnull=True).first()
    if session is None or session.expires_at <= _now():
        return None
    return session


def session_for(request, link):
    """The session the request must carry (X-Portal-Session): 401 session_required (none / unknown / closed) or 401
    session_expired."""
    from ..models import PortalSession

    raw = (request.headers.get(SESSION_HEADER) or "").strip()
    if not raw or len(raw) > 200:
        raise HrAutomationError("Please verify with the code sent to your email.", "session_required", 401)
    session = PortalSession.objects.filter(session_hash=_hash(raw), link=link, revoked_at__isnull=True).first()
    if session is None:
        raise HrAutomationError("Please verify with the code sent to your email.", "session_required", 401)
    now = _now()
    if session.expires_at <= now:
        raise HrAutomationError("Your session has ended. Please verify again.", "session_expired", 401)
    if session.last_seen_at is None or (now - session.last_seen_at).total_seconds() > 60:
        PortalSession.objects.filter(pk=session.pk).update(last_seen_at=now)
    return session


def logout(request, link) -> bool:
    """Close the session the request carries. True when there was one."""
    from ..models import PortalSession

    session = find_session(request, link)
    if session is None:
        return False
    PortalSession.objects.filter(pk=session.pk).update(revoked_at=_now())
    return True


# ─────────────────────────── the request budget ───────────────────────────

BUDGETS = {
    # bucket: (requests, seconds) per client address and link
    "open": (120, 600),
    "otp": (10, 3600),
    "verify": (30, 600),
    "logout": (30, 600),
    # a portal's own data calls (Phase 2: the onboarding form's auto-save, its uploads)
    "data": (600, 600),
    "upload": (60, 600),
}

# purpose -> fn() -> bool: whether the portal of that purpose asks for the e-mailed code (default: always). A module
# registers its own setting (Staff Onboarding: OnboardingSettings.require_otp).
_OTP_POLICY: dict[str, object] = {}


def register_otp_policy(purpose: str, fn) -> None:
    _OTP_POLICY[purpose] = fn


def otp_required(purpose: str) -> bool:
    fn = _OTP_POLICY.get(purpose)
    if fn is None:
        return True
    try:
        return bool(fn())
    except Exception:
        logger.exception("The code policy of the %s portal could not be read: asking for the code", purpose)
        return True


def throttle(request, token: str, bucket: str) -> None:
    """A simple per-address-and-link counter in the cache: 429 rate_limited once a bucket's budget is spent."""
    limit, window = BUDGETS[bucket]
    key = f"hrportal:{bucket}:{client_ip(request)}:{_hash(token)[:24]}"
    if cache.add(key, 1, timeout=window):
        return
    try:
        count = cache.incr(key)
    except ValueError:  # expired between add and incr
        cache.add(key, 1, timeout=window)
        return
    if count > limit:
        raise HrAutomationError(
            "Too many attempts. Please wait a few minutes and try again.",
            "rate_limited",
            429,
            retryAfterSeconds=window,
        )


def company_json() -> dict:
    from ..models import PayrollSettings

    ps = PayrollSettings.get()
    return {"name": ps.company_name or "UKTextiles", "logoUrl": ps.company_logo or None}
