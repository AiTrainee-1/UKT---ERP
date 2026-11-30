"""The persistent email queue: automatic emails (reminders, notices) waiting for their time.

    schedule(...)            one job per event_key (get_or_create): scheduling the same event twice never makes two emails
    cancel(module, ref_type, ref_id, stage=None, reason="")
                             completing a stage cancels its waiting reminders
    reschedule(event_key, due_at)
    tick(now=None)           the 60-second job (scheduler.py): claims the due jobs under a row lock (scheduled -> sending,
                             SKIP LOCKED, so two ticks can never claim the same job), asks the module's handler whether to
                             send (handlers[module](job) -> Decision), sends through email_service.send_email
                             (automatic=True, keep_attachments=True, job=job), then sent / retried / failed / skipped
    send_now(job), retry(job), cancel_job(job)  HR's buttons

Rules: nothing is claimed while Settings -> Automation's queue switch is off or outside its sending hours (India time;
due jobs wait for the window). A failure is retried `retry_minutes` later until `max_attempts`, then the job is failed.
An email whose Gmail Control switch is off is skipped (HR turned it off on purpose); one that can't go for a passing reason
(SMTP not set up, a development machine, the daily limit) counts as a failed attempt and is retried. A job is only ever
sent from the "sending" state its claim put it in, so the same event is never emailed twice.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from django.db import transaction
from django.utils import timezone

from .. import email_catalog, email_service
from . import activity
from .errors import HrAutomationError

logger = logging.getLogger(__name__)

MODULES = ("onboarding", "offboarding", "recruitment", "other")
BATCH = 50  # jobs claimed per tick


@dataclass
class Decision:
    """A module handler's answer for one due job: send it (with these extra params) or skip it (and why).
    `employee_id` links the email to an employee (Gmail Control's employee history, branch scoping of the log)."""

    send: bool = True
    params: dict | None = None
    reason: str = ""
    employee_id: int | None = None
    to: list[str] = field(default_factory=list)


_HANDLERS: dict[str, object] = {}
_AFTER_SEND: dict[str, object] = {}


def register_handler(module: str, fn) -> None:
    """fn(job) -> Decision, asked for every due job of `module` just before it is sent (no handler = send as stored)."""
    _HANDLERS[module] = fn


def register_after_send(module: str, fn) -> None:
    """fn(job, log), called once a job of `module` was sent (accepted by the mail server), e.g. to move the record to the
    stage that email starts. A failure in it is logged and never undoes the send (additive, Phase 2)."""
    _AFTER_SEND[module] = fn


def settings():
    from ..models import HrAutomationSettings

    return HrAutomationSettings.get()


# ─────────────────────────── scheduling ───────────────────────────


def schedule(
    module,
    ref_type,
    ref_id,
    stage,
    event_key,
    email_type,
    to,
    *,
    due_at,
    params,
    cc=(),
    attachments=None,
    recipient_name="",
    created_by="system",
):
    """The job for `event_key`, created the first time (scheduling it again returns the existing one unchanged)."""
    from ..models import AutomationJob
    from .mail import clean_addresses, join_addresses

    if email_catalog.get(email_type) is None:
        raise ValueError(f"Unknown email type: {email_type}")
    if not str(event_key or "").strip():
        raise ValueError("A queue job needs an event key")
    to_list = clean_addresses(to, "to", required=True)
    cc_list = clean_addresses(cc, "cc")
    job, _created = AutomationJob.objects.get_or_create(
        event_key=str(event_key).strip(),
        defaults={
            "module": module if module in MODULES else "other",
            "ref_type": ref_type or "",
            "ref_id": ref_id,
            "stage": stage or "",
            "email_type": email_type,
            "to_emails": join_addresses(to_list),
            "cc_emails": join_addresses(cc_list),
            "recipient_name": recipient_name or "",
            "params": dict(params or {}),
            "attachments": dict(attachments or {}),
            "due_at": due_at,
            "max_attempts": max(1, int(settings().max_attempts or 3)),
            "created_by": created_by or "system",
        },
    )
    return job


def cancel(module, ref_type, ref_id, stage=None, reason="") -> int:
    """Cancel the waiting jobs of a record (of one stage when given). Returns how many."""
    from ..models import AutomationJob as J

    qs = J.objects.filter(module=module, ref_type=ref_type or "", ref_id=ref_id, status=J.STATUS_SCHEDULED)
    if stage is not None:
        qs = qs.filter(stage=stage)
    return qs.update(status=J.STATUS_CANCELLED, cancelled_reason=reason or "", updated_at=timezone.now())


def reschedule(event_key, due_at):
    """Move a waiting job to a new time. Returns the job, or None when there is no waiting job for the key."""
    from ..models import AutomationJob as J

    updated = J.objects.filter(event_key=event_key, status=J.STATUS_SCHEDULED).update(
        due_at=due_at, updated_at=timezone.now()
    )
    return J.objects.filter(event_key=event_key).first() if updated else None


# ─────────────────────────── sending hours ───────────────────────────


def within_sending_hours(now=None, row=None) -> bool:
    """Settings -> Automation's window (India time). Both ends empty = any time; start > end = overnight."""
    from ..clock import FACTORY_TZ

    row = row or settings()
    start, end = row.sending_hours_start, row.sending_hours_end
    if start is None or end is None or start == end:
        return True
    t = (now or timezone.now()).astimezone(FACTORY_TZ).time()
    if start < end:
        return start <= t < end
    return t >= start or t < end


# ─────────────────────────── the tick ───────────────────────────


def tick(now=None) -> dict:
    """Send every due job (at most BATCH). Returns what happened: {claimed, sent, retry, failed, skipped} and why nothing
    was claimed (`disabled` / `outsideHours`)."""
    from ..models import AutomationJob as J

    summary = {"claimed": 0, "sent": 0, "retry": 0, "failed": 0, "skipped": 0}
    row = settings()
    if not row.queue_enabled:
        return {**summary, "disabled": True}
    now = now or timezone.now()
    _fail_stuck()
    if not within_sending_hours(now, row):
        return {**summary, "outsideHours": True}
    with transaction.atomic():
        ids = list(
            J.objects.select_for_update(skip_locked=True)
            .filter(status=J.STATUS_SCHEDULED, due_at__lte=now)
            .order_by("due_at", "id")
            .values_list("id", flat=True)[:BATCH]
        )
        if ids:
            J.objects.filter(id__in=ids, status=J.STATUS_SCHEDULED).update(
                status=J.STATUS_SENDING, updated_at=timezone.now()
            )
    summary["claimed"] = len(ids)
    for job in J.objects.filter(id__in=ids, status=J.STATUS_SENDING).order_by("due_at", "id"):
        try:
            outcome = _process(job, now=now, row=row)
        except Exception:
            logger.exception("Queue job %s could not be processed", job.pk)
            outcome = _attempt_failed(job, "The email could not be prepared (see the server log).", now, row)
        summary[outcome] = summary.get(outcome, 0) + 1
    return summary


STUCK_MINUTES = 15


def _fail_stuck() -> int:
    """A job still "sending" long after its claim was cut off (the server restarted mid-send). It is failed, never sent
    again on its own: the mail server may already have accepted it, so HR checks the email log and retries by hand."""
    from ..models import AutomationJob as J

    return J.objects.filter(
        status=J.STATUS_SENDING, updated_at__lt=timezone.now() - timedelta(minutes=STUCK_MINUTES)
    ).update(
        status=J.STATUS_FAILED,
        last_error="Interrupted while sending (the server restarted). Check the email log before retrying.",
        updated_at=timezone.now(),
    )


def _claim(job) -> bool:
    """Take one job for HR's Send now: only a waiting or failed one, and only if nobody else took it a moment ago."""
    from ..models import AutomationJob as J

    return bool(
        J.objects.filter(pk=job.pk, status__in=[J.STATUS_SCHEDULED, J.STATUS_FAILED, J.STATUS_SKIPPED]).update(
            status=J.STATUS_SENDING, updated_at=timezone.now()
        )
    )


def _not_sendable(job, ps) -> tuple[str, str] | None:
    """("skipped" | "retry", reason) when this email can't go now, else None. A Gmail Control switch that is off = skipped
    (HR's choice); SMTP not set up, a development machine or the daily limit = a failed attempt, retried later."""
    off = email_service.switch_off_reason(job.email_type)
    if off:
        return "skipped", off
    block = email_service.sending_block_reason(ps) or email_service.daily_limit_reason()
    if block:
        return "retry", block
    return None


def _process(job, *, now, row, final: bool = False) -> str:
    """Send one claimed job (status "sending"). Returns "sent" | "retry" | "failed" | "skipped". `final`: a failure
    fails the job at once (Send now)."""
    from ..models import AutomationJob as J
    from ..models import Employee, PayrollSettings
    from .mail import default_cc, join_addresses, parse_addresses

    job.refresh_from_db()
    if job.status != J.STATUS_SENDING:  # someone cancelled it after the claim: never send it
        return "skipped"
    params = dict(job.params or {})
    employee_id = job.ref_id if job.ref_type == "employee" else None
    to_list = parse_addresses(job.to_emails)
    handler = _HANDLERS.get(job.module)
    if handler is not None:
        decision = handler(job)
        if decision is not None and not decision.send:
            return _skip(job, decision.reason or "The module said this email is no longer needed.", now)
        if decision is not None:
            params.update(decision.params or {})
            employee_id = decision.employee_id or employee_id
            to_list = parse_addresses(decision.to) or to_list

    ps = PayrollSettings.get()
    refused = _not_sendable(job, ps)
    if refused is not None:
        kind, reason = refused
        return _skip(job, reason, now) if kind == "skipped" else _attempt_failed(job, reason, now, row, final=final)
    if not to_list:
        return _attempt_failed(job, "No email address to send it to.", now, row, final=True)

    cc_list = parse_addresses(job.cc_emails)
    for address in default_cc():
        if address.lower() not in {a.lower() for a in to_list + cc_list}:
            cc_list.append(address)
    employee = Employee.objects.filter(pk=employee_id).first() if employee_id else None
    log = email_service.send_email(
        job.email_type,
        to_email=to_list[0],
        extra_to=to_list[1:],
        cc=cc_list,
        params=params,
        ps=ps,
        recipient_name=job.recipient_name,
        employee=employee,
        attachments=lambda: job_attachments(job),
        related_module=job.module,
        ref_id=job.ref_id,
        ref_type=job.ref_type,
        automatic=True,
        keep_attachments=True,
        job=job,
    )
    if log is None or log.status != email_service.EMAIL_SENT:
        reason = (log.error_message if log is not None else "") or "The email was not sent."
        return _attempt_failed(job, reason, now, row, log=log, final=final)
    J.objects.filter(pk=job.pk).update(
        status=J.STATUS_SENT, attempts=job.attempts + 1, sent_log=log, last_error="", updated_at=timezone.now()
    )
    _letters_sent(job, log)
    after = _AFTER_SEND.get(job.module)
    if after is not None:
        try:
            after(job, log)
        except Exception:
            logger.exception("The after-send step of queue job %s failed", job.pk)
    activity.log(
        job.module,
        job.ref_type,
        job.ref_id,
        "email_sent",
        f"{email_catalog.label(job.email_type)} sent to {join_addresses(to_list)}",
        actor_type="system",
        detail=log.subject,
        data={"logId": log.pk, "jobId": job.pk, "eventKey": job.event_key, "stage": job.stage},
    )
    return "sent"


def job_attachments(job) -> list[tuple[str, bytes, str]]:
    """The files a job carries: {"letterIds": [...]} -> each issued letter's PDF (a revoked one, or one a newer version
    replaced while the job waited - a retry after a failed send - is left out)."""
    from ..models import IssuedLetter
    from .mail import letter_filename

    ids = [int(i) for i in (job.attachments or {}).get("letterIds") or [] if str(i).isdigit()]
    files = []
    for letter in IssuedLetter.objects.filter(pk__in=ids, revoked_at__isnull=True, superseded_by__isnull=True).order_by(
        "id"
    ):
        if letter.pdf:
            with letter.pdf.open("rb") as f:
                files.append((letter_filename(letter), f.read(), "application/pdf"))
    return files


def _letters_sent(job, log) -> None:
    from ..models import IssuedLetter

    ids = [int(i) for i in (job.attachments or {}).get("letterIds") or [] if str(i).isdigit()]
    if ids:
        IssuedLetter.objects.filter(pk__in=ids, revoked_at__isnull=True).update(sent_log=log)


def _skip(job, reason: str, now) -> str:
    from ..models import AutomationJob as J

    J.objects.filter(pk=job.pk).update(status=J.STATUS_SKIPPED, last_error=reason, updated_at=timezone.now())
    activity.log(
        job.module,
        job.ref_type,
        job.ref_id,
        "email_skipped",
        f"{email_catalog.label(job.email_type)} skipped",
        actor_type="system",
        detail=reason,
        data={"jobId": job.pk, "eventKey": job.event_key, "stage": job.stage},
    )
    return "skipped"


def _attempt_failed(job, reason: str, now, row, *, log=None, final: bool = False) -> str:
    """One failed attempt: retried `retry_minutes` later, or failed for good after `max_attempts`."""
    from ..models import AutomationJob as J

    attempts = job.attempts + 1
    if final or attempts >= max(1, job.max_attempts):
        # (sent_log stays empty: the attempts' log rows point at the job, EmailMessageLog.job)
        J.objects.filter(pk=job.pk).update(
            status=J.STATUS_FAILED, attempts=attempts, last_error=reason, updated_at=timezone.now()
        )
        activity.log(
            job.module,
            job.ref_type,
            job.ref_id,
            "email_failed",
            f"{email_catalog.label(job.email_type)} failed after {attempts} attempt{'s' if attempts != 1 else ''}",
            actor_type="system",
            detail=reason,
            data={"jobId": job.pk, "eventKey": job.event_key, "logId": getattr(log, "pk", None)},
        )
        return "failed"
    retry_at = (now or timezone.now()) + timedelta(minutes=max(1, int(row.retry_minutes or 15)))
    J.objects.filter(pk=job.pk).update(
        status=J.STATUS_SCHEDULED, attempts=attempts, last_error=reason, due_at=retry_at, updated_at=timezone.now()
    )
    return "retry"


# ─────────────────────────── HR's buttons ───────────────────────────


def send_now(job, by: str = ""):
    """Send one waiting / failed / skipped job at once (sending hours and the queue switch do not apply: HR asked).
    Raises HrAutomationError 409 `not_pending` for a job that is sent, sending or cancelled."""
    from ..models import AutomationJob as J

    if not _claim(job):
        raise HrAutomationError("This email is not waiting to be sent.", "not_pending", 409)
    J.objects.filter(pk=job.pk).update(attempts=0)
    job.refresh_from_db()
    row = settings()
    try:
        # one attempt: a failure fails the job at once (HR sees why and can retry), it is not queued again
        _process(job, now=timezone.now(), row=row, final=True)
    except Exception:
        logger.exception("Queue job %s could not be sent now", job.pk)
        _attempt_failed(job, "The email could not be prepared (see the server log).", timezone.now(), row, final=True)
    job.refresh_from_db()
    return job


def retry(job, by: str = ""):
    """Queue a failed or skipped job again, due now, with its attempts counted from zero."""
    from ..models import AutomationJob as J

    updated = J.objects.filter(pk=job.pk, status__in=[J.STATUS_FAILED, J.STATUS_SKIPPED]).update(
        status=J.STATUS_SCHEDULED, attempts=0, due_at=timezone.now(), updated_at=timezone.now()
    )
    if not updated:
        raise HrAutomationError("Only a failed or skipped email can be retried.", "not_failed", 409)
    job.refresh_from_db()
    return job


def cancel_job(job, reason: str = "", by: str = ""):
    """Cancel one waiting (or failed) job."""
    from ..models import AutomationJob as J

    updated = J.objects.filter(pk=job.pk, status__in=[J.STATUS_SCHEDULED, J.STATUS_FAILED]).update(
        status=J.STATUS_CANCELLED,
        cancelled_reason=(reason or "").strip() or (f"Cancelled by {by}" if by else "Cancelled"),
        updated_at=timezone.now(),
    )
    if not updated:
        raise HrAutomationError("Only a waiting or failed email can be cancelled.", "not_pending", 409)
    job.refresh_from_db()
    activity.log(
        job.module,
        job.ref_type,
        job.ref_id,
        "email_cancelled",
        f"{email_catalog.label(job.email_type)} cancelled",
        actor_type="hr" if by else "system",
        actor_name=by,
        detail=job.cancelled_reason,
        data={"jobId": job.pk, "eventKey": job.event_key},
    )
    return job


def job_json(job) -> dict:
    from .mail import parse_addresses

    return {
        "id": job.id,
        "module": job.module,
        "refType": job.ref_type,
        "refId": job.ref_id,
        "stage": job.stage,
        "eventKey": job.event_key,
        "emailType": job.email_type,
        "emailTypeLabel": email_catalog.label(job.email_type),
        "to": parse_addresses(job.to_emails),
        "cc": parse_addresses(job.cc_emails),
        "recipientName": job.recipient_name,
        "dueAt": _iso(job.due_at),
        "status": job.status,
        "attempts": job.attempts,
        "maxAttempts": job.max_attempts,
        "lastError": job.last_error,
        "sentLogId": job.sent_log_id,
        "cancelledReason": job.cancelled_reason,
        "createdBy": job.created_by,
        "createdAt": _iso(job.created_at),
        "updatedAt": _iso(job.updated_at),
    }


def _iso(value: datetime | None):
    return value.isoformat() if value else None
