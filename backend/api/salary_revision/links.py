"""The approver's secure approval link (owner 2026-12-04), on the pattern of the Loan & Advance auditor link
(settlement_automation/service.py): a random token, only its SHA-256 stored; it expires after Settings' link days
(SalaryRevisionSettings.link_days, default 7); a resend revokes every older link; it works ONCE (the decision stamps
used_at). It is sent through the existing email and WhatsApp services, which keep their own dev locks (email never goes
live on a dev machine; WhatsApp only to the allowed test employee) - nothing here sends anything directly.

The raw token exists only in the messages: HR never sees it (else HR could approve its own request). For a dev machine,
`manage.py salary_approval_link <id>` prints a fresh link for whoever runs the server.
"""

from __future__ import annotations

import hashlib
import html as html_lib
import logging
import secrets
from datetime import timedelta

from django.db.models import F
from django.utils import timezone

from ..models import SalaryApprovalLink as L
from ..models import SalaryRevision as R
from ..models import SalaryRevisionSettings

logger = logging.getLogger(__name__)

LINK_DAYS_MIN, LINK_DAYS_MAX = 1, 30
FRONTEND_PATH = "/salary-approval/"


class LinkError(Exception):
    def __init__(self, message: str, code: str, status: int):
        super().__init__(message)
        self.message, self.code, self.status = message, code, status


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def link_days() -> int:
    return max(LINK_DAYS_MIN, min(LINK_DAYS_MAX, int(SalaryRevisionSettings.get().link_days or 7)))


def public_origin(request) -> str:
    from ..settlement_automation.service import public_origin as origin

    return origin(request)


def issue(revision: R, approver, by: str) -> tuple[L, str]:
    """A fresh link for the request (every older one revoked): (row, the raw token - only ever sent)."""
    now = timezone.now()
    L.objects.filter(revision=revision, revoked_at__isnull=True, used_at__isnull=True).update(revoked_at=now)
    token = secrets.token_urlsafe(32)
    row = L.objects.create(
        revision=revision,
        token_hash=token_hash(token),
        approver=approver,
        created_by=by,
        expires_at=now + timedelta(days=link_days()),
    )
    return row, token


def revoke_all(revision: R) -> None:
    L.objects.filter(revision=revision, revoked_at__isnull=True, used_at__isnull=True).update(revoked_at=timezone.now())


def link_for(token: str, *, touch: bool = False) -> L:
    """The link behind a token, refusing an unknown / revoked / expired one (404 / 410). A used link still opens (it shows
    the decision); deciding again is refused by the caller."""
    token = str(token or "").strip()
    link = (
        L.objects.select_related("revision", "revision__employee").filter(token_hash=token_hash(token)).first()
        if 20 <= len(token) <= 200
        else None
    )
    if link is None:
        raise LinkError("This approval link is not valid.", "link_invalid", 404)
    if link.used_at is None and link.revoked_at is not None:
        raise LinkError(
            "This approval link was replaced by a newer one or closed by HR. Please use the latest message.",
            "link_revoked",
            410,
        )
    if link.used_at is None and link.expires_at <= timezone.now():
        raise LinkError("This approval link has expired. Please ask HR to send it again.", "link_expired", 410)
    if touch:
        now = timezone.now()
        L.objects.filter(pk=link.pk).update(
            open_count=F("open_count") + 1, last_opened_at=now, first_opened_at=link.first_opened_at or now
        )
    return link


# ─────────────────────────────── sending ───────────────────────────────


def _mask_email(address: str | None) -> str | None:
    if not address or "@" not in address:
        return None
    name, domain = address.split("@", 1)
    return f"{name[:1]}***@{domain}"


def _mask_phone(phone: str | None) -> str | None:
    digits = "".join(ch for ch in str(phone or "") if ch.isdigit())
    return f"******{digits[-4:]}" if len(digits) >= 4 else None


def _when(dt) -> str:
    from ..clock import FACTORY_TZ

    return dt.astimezone(FACTORY_TZ).strftime("%d %b %Y, %I:%M %p")


def _button(url: str, expires) -> tuple[str, str]:
    link = html_lib.escape(url, quote=True)
    when = html_lib.escape(_when(expires))
    block = (
        '<div style="text-align:center;margin:22px 0 16px">'
        f'<a href="{link}" style="display:inline-block;background:#1e3a8a;color:#ffffff;text-decoration:none;'
        'font-weight:bold;font-size:15px;padding:13px 30px;border-radius:8px">Review &amp; Decide</a>'
        "</div>"
        '<p style="margin:0 0 6px;font-size:12px;color:#64748b;text-align:center">'
        f"This secure link is for you alone, works once and until {when} (India time).</p>"
        '<p style="margin:0 0 18px;font-size:11px;color:#94a3b8;text-align:center;word-break:break-all">'
        f'If the button does not open, copy this address into your browser:<br><a href="{link}" '
        f'style="color:#1e3a8a">{link}</a></p>'
    )
    text = f"Review & Decide: {url}\nThis secure link is for you alone, works once and until {_when(expires)} (India time)."
    return block, text


def send(revision: R, link: L, token: str, request, approver, params: dict, hr_user_id: int | None) -> dict:
    """Send the link to the approver by email and WhatsApp. Never raises: returns (and stores on the link) each channel's
    outcome {"status", "to", "detail"}."""
    from .. import email_service, whatsapp_service
    from ..models import PayrollSettings

    url = f"{public_origin(request)}{FRONTEND_PATH}{token}"
    params = {**params, "approval_link": url, "link_expires": _when(link.expires_at)}
    channels: dict[str, dict] = {}

    # email
    address = (getattr(approver, "email", None) or "").strip()
    if not address:
        channels["email"] = {"status": "skipped", "to": None, "detail": "No email address on the approver's profile."}
    else:
        try:
            block, text = _button(url, link.expires_at)
            log = email_service.send_email(
                "salary_approval_request",
                to_email=address,
                params=params,
                ps=PayrollSettings.get(),
                recipient_name=params.get("approver_name", ""),
                employee=approver,
                related_module="increment",
                ref_id=revision.pk,
                ref_type="salary_revision",
                sent_by_id=hr_user_id,
                report_html=block,
                report_text=text,
            )
            status = getattr(log, "status", None) or "failed"
            detail = "" if status == email_service.EMAIL_SENT else (getattr(log, "error_message", "") or "")
            channels["email"] = {"status": status, "to": _mask_email(address), "detail": detail, "logId": log.pk}
        except Exception as exc:  # a mail problem never stops the request
            logger.exception("Salary approval email for revision %s failed", revision.pk)
            channels["email"] = {"status": "failed", "to": _mask_email(address), "detail": str(exc)[:300]}

    # WhatsApp
    phone = getattr(approver, "phone", None)
    if not phone:
        channels["whatsapp"] = {"status": "skipped", "to": None, "detail": "No phone number on the approver's profile."}
    else:
        reason = whatsapp_service.switch_off_reason("salary_approval_request", "increment")
        log = whatsapp_service.send_notification(
            approver,
            "salary_approval_request",
            {k: params.get(k, "") for k in _WHATSAPP_KEYS} | {"valid_until": params["link_expires"]},
            dedupe_key=f"salary_approval:{link.pk}",
            document_ref_id=revision.pk,
            related_module="increment",
            announce=False,
        )
        if log is None:
            detail = reason or "WhatsApp is not set up on this server."
            channels["whatsapp"] = {"status": "skipped", "to": _mask_phone(phone), "detail": detail}
        else:
            channels["whatsapp"] = {
                "status": log.status,
                "to": _mask_phone(phone),
                "detail": log.error_message or "",
                "logId": log.pk,
            }
    L.objects.filter(pk=link.pk).update(channels=channels)
    link.channels = channels
    return channels


_WHATSAPP_KEYS = (
    "approver_name",
    "request_type",
    "employee_name",
    "employee_code",
    "current_salary",
    "new_salary",
    "change",
    "effective_from",
    "reason",
    "approval_link",
)


def delivered(channels: dict) -> bool:
    """Did at least one channel take the link (sent, or queued for WhatsApp)?"""
    ok = {"sent", "queued", "sending", "accepted", "delivered", "read"}
    return any((c or {}).get("status") in ok for c in (channels or {}).values())


def link_json(link: L | None) -> dict | None:
    if link is None:
        return None
    now = timezone.now()
    return {
        "sentAt": link.created_at.isoformat() if link.created_at else None,
        "expiresAt": link.expires_at.isoformat(),
        "expired": link.used_at is None and link.expires_at <= now,
        "active": link.revoked_at is None and link.used_at is None and link.expires_at > now,
        "usedAt": link.used_at.isoformat() if link.used_at else None,
        "openedAt": link.first_opened_at.isoformat() if link.first_opened_at else None,
        "openCount": link.open_count,
        "channels": {
            name: {k: v for k, v in (value or {}).items() if k in ("status", "to", "detail")}
            for name, value in (link.channels or {}).items()
        },
    }
