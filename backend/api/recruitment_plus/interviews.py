"""Interview rounds of an applicant: schedule (the invitation email with a calendar file), reschedule, feedback, complete /
cancel / no-show, the reminder (Settings interview_reminder_hours > 0: a queue job to the candidate and the interviewers),
and the schedule list of the Interviews page."""

from __future__ import annotations

import logging
from datetime import datetime, timedelta
from datetime import timezone as dt_timezone

from django.db.models import Q
from django.utils import timezone
from django.utils.dateparse import parse_datetime

from .. import email_service
from ..clock import FACTORY_TZ
from ..hr_automation import activity, mail, queue
from ..hr_automation.errors import HrAutomationError
from . import common, config
from . import constants as C

logger = logging.getLogger(__name__)

MAX_INTERVIEWERS = 10


def scoped(request=None):
    from ..models import Interview

    qs = Interview.objects.select_related("applicant__job__department", "applicant__job__branch")
    scope = common.scope(request)
    if scope is not None:
        qs = qs.filter(
            Q(applicant__job__branch_id=scope) | Q(applicant__job__branch__isnull=True,
                                                   applicant__job__department__branch_id=scope)
        )  # fmt: skip
    return qs


def get(request, pk):
    i = scoped(request).filter(pk=pk).first()
    if i is None:
        raise HrAutomationError("Interview not found.", "not_found", 404)
    return i


def local_text(moment) -> str:
    return moment.astimezone(FACTORY_TZ).strftime("%A, %d %B %Y at %I:%M %p") if moment else ""


def row(i, *, with_applicant: bool = False) -> dict:
    out = {
        "id": i.pk,
        "applicantId": i.applicant_id,
        "round": i.round,
        "title": i.title or f"Round {i.round}",
        "scheduledAt": common.iso(i.scheduled_at),
        "endsAt": common.iso(i.scheduled_at + timedelta(minutes=i.duration_min or 0)) if i.scheduled_at else None,
        "durationMin": i.duration_min,
        "mode": i.mode,
        "modeLabel": C.MODE_LABEL.get(i.mode, i.mode),
        "locationOrLink": i.location_or_link or "",
        "interviewers": list(i.interviewers or []),
        "status": i.status,
        "feedback": i.feedback or "",
        "rating": i.rating,
        "recommendation": i.recommendation or None,
        "decidedBy": i.decided_by or None,
        "decidedAt": common.iso(i.decided_at),
        "cancelReason": i.cancel_reason or None,
        "inviteSentAt": common.iso(i.invite_sent_at),
        "inviteLogId": i.invite_log_id,
        "createdBy": i.created_by or None,
        "createdAt": common.iso(i.created_at),
        "updatedAt": common.iso(i.updated_at),
    }
    if with_applicant:
        a = i.applicant
        out["applicant"] = {"id": a.pk, "name": a.name, "email": a.email, "ref": a.ref_no, "stage": a.stage}
        out["opening"] = {"id": a.job_id, "title": a.job.title} if a.job_id else None
    return out


# ─────────────────────────── reading the body ───────────────────────────


def _when(data, key="scheduledAt", *, required=False):
    raw = data.get(key)
    if raw in (None, ""):
        if required:
            raise HrAutomationError("The interview date and time are required.", key, field=key)
        return None
    moment = parse_datetime(str(raw).strip()) if isinstance(raw, str) else None
    if moment is None:
        raise HrAutomationError("The interview time must look like 2026-12-05T10:30.", key, field=key)
    if timezone.is_naive(moment):
        moment = moment.replace(tzinfo=FACTORY_TZ)  # what HR typed is India time
    return moment


def _interviewers(data) -> list[dict]:
    from ..models import Employee

    raw = data.get("interviewers")
    if raw in (None, ""):
        return []
    if not isinstance(raw, list):
        raise HrAutomationError("interviewers must be a list of {name, employeeId?, email?}.", "interviewers",
                                field="interviewers")  # fmt: skip
    if len(raw) > MAX_INTERVIEWERS:
        raise HrAutomationError(f"At most {MAX_INTERVIEWERS} interviewers.", "interviewers", field="interviewers")
    out = []
    for item in raw:
        if isinstance(item, str):
            item = {"name": item}
        if not isinstance(item, dict):
            raise HrAutomationError("Each interviewer is {name, employeeId?, email?}.", "interviewers",
                                    field="interviewers")  # fmt: skip
        emp = None
        if item.get("employeeId") not in (None, ""):
            emp = Employee.objects.filter(pk=common.to_id(item.get("employeeId"))).first()
            if emp is None:
                raise HrAutomationError("An interviewer employee was not found.", "interviewers", field="interviewers")
        name = str(item.get("name") or (f"{emp.first_name} {emp.last_name}".strip() if emp else "")).strip()[:120]
        email = str(item.get("email") or (emp.email if emp else "") or "").strip()
        if not name:
            raise HrAutomationError("Each interviewer needs a name.", "interviewers", field="interviewers")
        if email and not email_service._ADDRESS.fullmatch(email):
            raise HrAutomationError(f"'{email}' is not a valid email address.", "interviewers", field="interviewers")
        entry = {"name": name}
        if emp is not None:
            entry["employeeId"] = emp.pk
        if email:
            entry["email"] = email
        out.append(entry)
    return out


# ─────────────────────────── the invitation ───────────────────────────


def _ics_text(value: str) -> str:
    return (
        str(value or "").replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\r\n", "\n")
        .replace("\n", "\\n")
    )  # fmt: skip


def ics(i, *, company: str = "") -> bytes:
    """A calendar invitation (RFC 5545) for the interview."""
    start = i.scheduled_at.astimezone(dt_timezone.utc)
    end = start + timedelta(minutes=i.duration_min or 30)
    fmt = "%Y%m%dT%H%M%SZ"
    a = i.applicant
    title = f"Interview: {a.job.title if a.job_id else 'Interview'} ({i.title or f'Round {i.round}'})"
    desc = f"{company or 'Interview'} - {C.MODE_LABEL.get(i.mode, i.mode)}"
    if i.location_or_link:
        desc += f"\n{i.location_or_link}"
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//UKTextiles HRMS//Recruitment//EN",
        "METHOD:REQUEST",
        "CALSCALE:GREGORIAN",
        "BEGIN:VEVENT",
        f"UID:interview-{i.pk}-{i.reminder_seq}@uktextiles-hrms",
        f"SEQUENCE:{i.reminder_seq}",
        f"DTSTAMP:{timezone.now().astimezone(dt_timezone.utc).strftime(fmt)}",
        f"DTSTART:{start.strftime(fmt)}",
        f"DTEND:{end.strftime(fmt)}",
        f"SUMMARY:{_ics_text(title)}",
        f"LOCATION:{_ics_text(i.location_or_link or C.MODE_LABEL.get(i.mode, i.mode))}",
        f"DESCRIPTION:{_ics_text(desc)}",
        "STATUS:CONFIRMED" if i.status == "scheduled" else "STATUS:CANCELLED",
        "END:VEVENT",
        "END:VCALENDAR",
    ]
    return ("\r\n".join(lines) + "\r\n").encode("utf-8")


def params(i) -> dict:
    a = i.applicant
    return {
        "candidate_name": a.name,
        "job_title": a.job.title if a.job_id else "",
        "application_ref": a.ref_no or "",
        "interview_round": i.title or f"Round {i.round}",
        "interview_datetime": local_text(i.scheduled_at),
        "interview_duration": f"{i.duration_min} minutes",
        "interview_mode": C.MODE_LABEL.get(i.mode, i.mode),
        "interview_location": i.location_or_link or "",
        "interviewers": ", ".join(x.get("name", "") for x in (i.interviewers or []) if x.get("name")),
    }


def send_invite(i, request=None) -> dict:
    """The invitation (catalog type recruitment_interview_invite) with the .ics attached. {status, logId, error}."""
    a = i.applicant
    if not a.email:
        return {"status": "failed", "logId": None, "error": "The applicant has no email address."}
    ps = mail.smtp_account(request)
    company = email_service.company_name(ps)
    log = email_service.send_email(
        "recruitment_interview_invite",
        to_email=a.email,
        params=params(i),
        ps=ps,
        recipient_name=a.name,
        attachments=lambda: [("interview.ics", ics(i, company=company), "text/calendar")],
        related_module=C.MODULE,
        ref_type=C.REF_APPLICANT,
        ref_id=a.pk,
        sent_by_id=mail.hr_user_id(request),
    )
    ok = log is not None and log.status == email_service.EMAIL_SENT
    if ok:
        i.invite_sent_at = timezone.now()
        i.invite_log = log
        i.save(update_fields=["invite_sent_at", "invite_log", "updated_at"])
    activity.log(C.MODULE, C.REF_APPLICANT, a.pk, "email_sent" if ok else "email_failed",
                 ("Interview invitation sent to " if ok else "Interview invitation not sent to ") + a.email,
                 actor_type="hr" if request is not None else "system", actor_name=common.hr_name(request),
                 detail="" if ok else (log.error_message if log is not None else ""),
                 data={"logId": log.pk if log is not None else None, "interviewId": i.pk})  # fmt: skip
    return {
        "status": log.status if log is not None else "blocked",
        "logId": log.pk if log is not None else None,
        "error": (log.error_message or None) if log is not None and not ok else None,
    }


# ─────────────────────────── the reminder ───────────────────────────


def _event_key(i) -> str:
    return f"recruitment:interview:{i.pk}:reminder:{i.reminder_seq}"


def plan_reminder(i) -> None:
    """Settings interview_reminder_hours > 0: one email to the candidate and the interviewers that many hours before
    (only when that moment is still ahead). Re-planned on every reschedule; cancelled with the interview."""
    queue.cancel(C.MODULE, C.REF_INTERVIEW, i.pk, stage="reminder", reason="Re-planned")
    hours = int(config.get().interview_reminder_hours or 0)
    if hours <= 0 or i.status != "scheduled":
        return
    due = i.scheduled_at - timedelta(hours=hours)
    if due <= timezone.now():
        return
    to = [i.applicant.email] if i.applicant.email else []
    to += [x["email"] for x in (i.interviewers or []) if x.get("email")]
    if not to:
        return
    try:
        queue.schedule(
            C.MODULE, C.REF_INTERVIEW, i.pk, "reminder", _event_key(i), "recruitment_interview_reminder", to,
            due_at=due, params={**params(i), "scheduledAt": i.scheduled_at.isoformat()},
            recipient_name=i.applicant.name, created_by="system",
        )  # fmt: skip
    except Exception:
        logger.exception("Could not plan the reminder of interview %s", i.pk)


# ─────────────────────────── HR's steps ───────────────────────────


def schedule(a, data, request):
    """POST applicants/<id>/interviews: a new round (the next number unless given). The applicant moves to "interview"
    when still before it. `sendInvite` (default true) emails the invitation with the calendar file."""
    from ..models import Interview
    from . import applicants

    if a.stage in C.CLOSED_STAGES:
        raise HrAutomationError(f"This applicant is {C.STAGE_LABEL[a.stage].lower()}.", "closed", 409)
    when = _when(data, required=True)
    if when < timezone.now() - timedelta(hours=1):
        raise HrAutomationError("The interview time has already passed.", "scheduledAt", field="scheduledAt")
    s = config.get()
    last = a.interview_rounds.order_by("-round").values_list("round", flat=True).first() or 0
    by = common.hr_name(request)
    i = Interview.objects.create(
        applicant=a,
        round=common.integer(data, "round", 1, 20, label="Round", default=last + 1),
        title=common.text(data, "title", label="Title"),
        scheduled_at=when,
        duration_min=common.integer(
            data, "durationMin", 5, 480, label="Duration (minutes)", default=s.default_interview_minutes or 30
        ),  # fmt: skip
        mode=common.choice(data, "mode", C.MODE_KEYS, default="in_person", label="Mode"),
        location_or_link=common.text(data, "locationOrLink", label="Location or link", limit=500),
        interviewers=_interviewers(data),
        created_by=by,
    )
    a.interview_date = when.astimezone(FACTORY_TZ).strftime("%Y-%m-%dT%H:%M")
    a.save(update_fields=["interview_date", "updated_at"])
    if a.stage in C.BEFORE_INTERVIEW:
        applicants.set_stage(a, "interview", by=by, reason=f"Interview scheduled ({i.title or f'Round {i.round}'})")
    activity.log(C.MODULE, C.REF_APPLICANT, a.pk, "interview_scheduled",
                 f"Interview scheduled: {i.title or f'Round {i.round}'}, {local_text(when)}", actor_type="hr",
                 actor_name=by, data={"interviewId": i.pk})  # fmt: skip
    invite = None
    send = common.flag(data.get("sendInvite"), "sendInvite") if "sendInvite" in data else True
    if send:
        invite = send_invite(i, request)
    plan_reminder(i)
    return i, invite


def update(i, data, request):
    """PATCH interviews/<id>: reschedule (scheduledAt, durationMin, mode, locationOrLink, interviewers, title, round;
    `sendInvite` re-sends the invitation), feedback / rating / recommendation, status completed | cancelled | no_show |
    scheduled (cancel needs `reason`)."""
    by = common.hr_name(request)
    changed = []
    when = _when(data) if "scheduledAt" in data else None
    if when is not None and when != i.scheduled_at:
        i.scheduled_at = when
        i.reminder_seq += 1
        changed += ["scheduled_at", "reminder_seq"]
    if "durationMin" in data:
        i.duration_min = common.integer(data, "durationMin", 5, 480, label="Duration (minutes)", required=True)
        changed.append("duration_min")
    if "mode" in data:
        i.mode = common.choice(data, "mode", C.MODE_KEYS, label="Mode")
        changed.append("mode")
    if "locationOrLink" in data:
        i.location_or_link = common.text(data, "locationOrLink", label="Location or link", limit=500)
        changed.append("location_or_link")
    if "interviewers" in data:
        i.interviewers = _interviewers(data)
        changed.append("interviewers")
    if "title" in data:
        i.title = common.text(data, "title", label="Title")
        changed.append("title")
    if "round" in data:
        i.round = common.integer(data, "round", 1, 20, label="Round", required=True)
        changed.append("round")
    if "feedback" in data:
        i.feedback = common.text(data, "feedback", label="Feedback", limit=8000)
        changed.append("feedback")
    if "rating" in data:
        i.rating = common.integer(data, "rating", 1, 5, label="Rating")
        changed.append("rating")
    if "recommendation" in data:
        value = str(data.get("recommendation") or "").strip()
        if value and value not in C.RECOMMENDATIONS:
            raise HrAutomationError(f"recommendation must be one of: {', '.join(C.RECOMMENDATIONS)}.",
                                    "recommendation", field="recommendation")  # fmt: skip
        i.recommendation = value
        changed.append("recommendation")
    status = None
    if "status" in data:
        status = common.choice(data, "status", C.INTERVIEW_STATUSES, label="Status")
        if status != i.status:
            if status == "cancelled":
                reason = str(data.get("reason") or data.get("cancelReason") or "").strip()
                if len(reason) < 3:
                    raise HrAutomationError("Write why the interview is cancelled.", "reason", field="reason")
                i.cancel_reason = reason[:1000]
                changed.append("cancel_reason")
            i.status = status
            changed.append("status")
            if status in ("completed", "no_show"):
                i.decided_by = by
                i.decided_at = timezone.now()
                changed += ["decided_by", "decided_at"]
    if {"feedback", "rating", "recommendation"} & set(changed) and not i.decided_by:
        i.decided_by = by
        i.decided_at = timezone.now()
        changed += ["decided_by", "decided_at"]
    if not changed:
        return i, None
    i.save(update_fields=[*dict.fromkeys(changed), "updated_at"])
    a = i.applicant
    if "scheduled_at" in changed:
        a.interview_date = i.scheduled_at.astimezone(FACTORY_TZ).strftime("%Y-%m-%dT%H:%M")
        a.save(update_fields=["interview_date", "updated_at"])
    title = {
        "completed": "Interview completed",
        "cancelled": "Interview cancelled",
        "no_show": "Candidate did not attend the interview",
        "scheduled": "Interview scheduled again",
    }.get(status or "", "Interview rescheduled" if "scheduled_at" in changed else "Interview updated")
    detail = i.cancel_reason if status == "cancelled" else (f"Feedback: {i.feedback[:300]}" if i.feedback else "")
    activity.log(C.MODULE, C.REF_APPLICANT, a.pk, "interview_updated", f"{title}: {i.title or f'Round {i.round}'}",
                 actor_type="hr", actor_name=by, detail=detail, data={"interviewId": i.pk, "changed": changed})  # fmt: skip
    invite = None
    if "scheduled_at" in changed and i.status == "scheduled" and data.get("sendInvite") not in (None, "", False,
                                                                                              "false", "0", 0):  # fmt: skip
        invite = send_invite(i, request)
    if {"scheduled_at", "status", "interviewers"} & set(changed):
        plan_reminder(i)
    return i, invite


def schedule_list(request) -> dict:
    p = request.query_params
    qs = scoped(request)
    now = timezone.now()
    today = now.astimezone(FACTORY_TZ).date()
    start_of = lambda d: datetime.combine(d, datetime.min.time(), tzinfo=FACTORY_TZ)  # noqa: E731
    rng = (p.get("range") or "upcoming").strip()
    if rng == "today":
        qs = qs.filter(scheduled_at__gte=start_of(today), scheduled_at__lt=start_of(today + timedelta(days=1)))
    elif rng == "week":
        monday = today - timedelta(days=today.weekday())
        qs = qs.filter(scheduled_at__gte=start_of(monday), scheduled_at__lt=start_of(monday + timedelta(days=7)))
    elif rng == "upcoming":
        qs = qs.filter(scheduled_at__gte=now)
    elif rng == "past":
        qs = qs.filter(scheduled_at__lt=now)
    elif rng != "all":
        raise HrAutomationError("range must be today, week, upcoming, past or all.", "range", field="range")
    for key, lookup in (("from", "scheduled_at__gte"), ("to", "scheduled_at__lt")):
        if p.get(key):
            try:
                d = common.parse_date(p[key])
            except ValueError:
                raise HrAutomationError(f"{key} must be a date like 2026-12-01.", key, field=key)
            qs = qs.filter(**{lookup: start_of(d if key == "from" else d + timedelta(days=1))})
    if p.get("status"):
        qs = qs.filter(status__in=[s.strip() for s in p["status"].split(",") if s.strip()])
    applicant = common.param_id(request, "applicantId")
    if applicant:
        qs = qs.filter(applicant_id=applicant)
    opening = common.param_id(request, "opening")
    if opening:
        qs = qs.filter(applicant__job_id=opening)
    order = ("-scheduled_at", "-id") if rng == "past" else ("scheduled_at", "id")
    rows = list(qs.order_by(*order)[:500])
    return {"items": [row(i, with_applicant=True) for i in rows], "total": len(rows), "range": rng}
