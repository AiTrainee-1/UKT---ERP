"""HTTP side of the HR Automation engine.

HR (require_hr; permission key `recruitment.communication` for everything under /api/hr-automation/ - View reads, Edit
sends and edits; `recruitment.settings` for /api/hr-automation/settings). A branch login sees and acts on its own branch's
employees only (emails, letters, records that are an employee or a resignation); the settings are company-wide.

    GET    /api/hr-automation/emails?module=&refType=&refId=&status=&q=&manual=&page=&pageSize=
    GET    /api/hr-automation/emails/<id>
    GET    /api/hr-automation/emails/<id>/attachments/<aid>
    POST   /api/hr-automation/emails/preview          {module, refType, refId, subject, body, heading?, employeeId?}
    POST   /api/hr-automation/emails/compose          multipart or JSON: to, cc, bcc, subject, body, heading, module,
                                                      refType, refId, employeeId, letterIds, files
    POST   /api/hr-automation/emails/<id>/resend      {to?, cc?}
    GET    /api/hr-automation/stats?module=
    GET    /api/hr-automation/queue?module=&refType=&refId=&status=&page=&pageSize=
    POST   /api/hr-automation/queue/<id>/cancel|send-now|retry
    GET    /api/hr-automation/variables?module=&refType=
    GET    /api/hr-automation/letter-templates?module=          POST (create)
    GET    /api/hr-automation/letter-templates/<id>             PUT, DELETE
    GET    /api/hr-automation/letter-templates/<id>/versions
    POST   /api/hr-automation/letter-templates/<id>/preview     -> application/pdf
    GET    /api/hr-automation/letters?module=&refType=&refId=   POST (issue a letter: additive)
    GET    /api/hr-automation/letters/<id>/pdf
    POST   /api/hr-automation/letters/<id>/revoke               {reason} (additive)
    GET    /api/hr-automation/activity?module=&refType=&refId=
    GET    /api/hr-automation/settings                          PUT (Edit on recruitment.settings, company-wide)
    POST   /api/hr-automation/portal-test-link                  {email} -> a "test" portal link (additive)

Public portal (no login: the e-mailed expiring link and a one-time code are the key; Cache-Control no-store, noindex,
no referrer; a per-address-and-link request budget):

    GET    /api/portal/<purpose>/<token>              {purpose, email (masked), expiresAt, otpRequired, verified, company}
    POST   /api/portal/<purpose>/<token>/otp          {sent, resendInSeconds, expiresInMinutes}
    POST   /api/portal/<purpose>/<token>/verify       {code} -> {session, expiresAt}
    POST   /api/portal/<purpose>/<token>/logout       closes the X-Portal-Session session
"""

from __future__ import annotations

import re
from datetime import datetime, time, timedelta

from django.db.models import Count, Q
from django.http import FileResponse, HttpResponse
from django.utils import timezone
from rest_framework.decorators import api_view, parser_classes
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.request import Request
from rest_framework.response import Response

from .. import email_catalog as catalog
from .. import email_service
from ..audit_utils import log_action
from ..auth import get_hr_display_name, require_hr
from ..branch_scope import get_branch_scope
from ..clock import FACTORY_TZ
from . import activity, letters, mail, portal, queue, variables
from .errors import HrAutomationError

SETTINGS_KEY = "recruitment.settings"
COMMUNICATION_KEY = "recruitment.communication"
MODULES = mail.HR_MODULES
DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE = 25, 100


def _refusal(exc: HrAutomationError) -> Response:
    return Response({"error": exc.message, "code": exc.code, **exc.extra}, status=exc.status)


def _data(request: Request):
    return request.data if hasattr(request.data, "get") else {}


def _int(value):
    try:
        return int(str(value).strip()) if value not in (None, "") else None
    except (TypeError, ValueError):
        raise HrAutomationError("A number was expected.", "invalid")


def _list(data, key: str) -> list:
    """A repeated / comma-separated / JSON-list field."""
    if hasattr(data, "getlist"):
        values = list(data.getlist(key)) + list(data.getlist(f"{key}[]"))
        if len(values) == 1 and isinstance(values[0], (list, tuple)):
            return list(values[0])
        return values
    value = data.get(key)
    if value in (None, ""):
        return []
    return list(value) if isinstance(value, (list, tuple)) else [value]


def _page(request: Request) -> tuple[int, int]:
    try:
        page = max(1, int(request.query_params.get("page") or 1))
        size = max(1, min(MAX_PAGE_SIZE, int(request.query_params.get("pageSize") or DEFAULT_PAGE_SIZE)))
    except ValueError:
        raise HrAutomationError("page and pageSize must be numbers.", "invalid")
    return page, size


def _may(request: Request, key: str) -> bool:
    """Has this login Edit on `key`? (The middleware already refuses a change without it; this is for `canChange`.)"""
    from ..models import HRUser
    from ..permission_registry import effective_permissions, resolve_permission

    user_id = (getattr(request, "jwt_user", None) or {}).get("hrUserId")
    hr = HRUser.objects.select_related("role").filter(pk=user_id, is_active=True).first() if user_id else None
    if hr is None:
        return False
    return bool(hr.is_super_admin) or resolve_permission(effective_permissions(hr), key) == "edit"


def _company_wide(request: Request) -> None:
    if get_branch_scope(request) is not None:
        raise HrAutomationError(
            "These settings are company-wide: a branch login can look but not change them.", "branch_scope", 403
        )


# ─────────────────────────── records and branch scope ───────────────────────────


def _employee(request: Request, employee_id):
    from ..models import Employee

    pk = _int(employee_id)
    if pk is None:
        return None
    emp = Employee.objects.select_related("department", "designation", "branch").filter(pk=pk).first()
    branch = get_branch_scope(request)
    if emp is None or (branch is not None and emp.branch_id != branch):
        raise HrAutomationError("Employee not found.", "not_found", 404)
    return emp


def _ref_employee(request: Request, ref_type: str, ref_id):
    """The employee a record is (an employee) or belongs to (a resignation), so the email is linked to them (Gmail Control's
    employee history, the branch rule of the log) and goes from their branch's account."""
    if ref_id is None:
        return None
    if ref_type == "employee":
        return _employee(request, ref_id)
    if ref_type == "resignation":
        from ..models import ResignationRequest

        employee_id = ResignationRequest.objects.filter(pk=ref_id).values_list("employee_id", flat=True).first()
        return _employee(request, employee_id) if employee_id else None
    return None


def _check_ref(request: Request, ref_type: str, ref_id) -> None:
    """A branch login may only work on its own branch's employees (a record that is an employee or a resignation)."""
    branch = get_branch_scope(request)
    if branch is None or ref_id is None:
        return
    from ..models import Employee, ResignationRequest

    if ref_type == "employee":
        ok = Employee.objects.filter(pk=ref_id, branch_id=branch).exists()
    elif ref_type == "resignation":
        ok = ResignationRequest.objects.filter(pk=ref_id, employee__branch_id=branch).exists()
    elif ref_type == "onboarding_candidate":  # Staff Onboarding (Phase 2): the candidate's unit
        from ..models import OnboardingCandidate

        ok = OnboardingCandidate.objects.filter(pk=ref_id, branch_id=branch).exists()
    elif ref_type in ("applicant", "job_opening", "requisition", "interview"):  # Recruitment & Workforce (2026-11-30)
        from ..recruitment_plus import applicants, interviews, openings, requisitions

        scoped = {
            "applicant": applicants.scoped,
            "job_opening": openings.scoped,
            "requisition": requisitions.scoped,
            "interview": interviews.scoped,
        }[ref_type]
        ok = scoped(request).filter(pk=ref_id).exists()
    else:
        return
    if not ok:
        raise HrAutomationError("Record not found.", "not_found", 404)


def _module(value) -> str:
    module = str(value or "").strip()
    return module if module in MODULES else "other"


# ─────────────────────────── the email log ───────────────────────────


def _automation_types() -> set[str]:
    types = {mail.MANUAL_TYPE, "portal_otp"}
    for module in ("onboarding", "offboarding", "recruitment"):
        types.update(catalog.types_in(module))
    return types


def _scope_q(module: str = "") -> Q:
    """The emails these pages show: the HR Automation modules' own (onboarding, offboarding, recruitment, hand-written and
    portal codes, anything about a record), never the rest of the HRMS's mail (that is Gmail Control's)."""
    base = Q(related_module__in=MODULES) | Q(email_type__in=_automation_types()) | ~Q(ref_type="")
    if not module or module == "all":
        return base
    q = Q(related_module=module)
    if module != "other" and catalog.types_in(module):
        q |= Q(email_type__in=catalog.types_in(module))
    return base & q


def _logs(request: Request, module: str = ""):
    from ..email_control_views import _messages_qs  # Gmail Control's branch rule for the history

    return _messages_qs(request).filter(_scope_q(module)).prefetch_related("attachments")


def email_row(m) -> dict:
    kept = list(m.attachments.all())
    names = [a.filename for a in kept] or [n for n in (m.attachment_name or "").split(", ") if n.strip()]
    module = m.related_module if m.related_module in MODULES else catalog.module_of(m.email_type)
    sent_by = (m.sent_by.full_name or m.sent_by.username) if m.sent_by_id and m.sent_by else None
    return {
        "id": m.id,
        "emailType": m.email_type,
        "emailTypeLabel": catalog.label(m.email_type),
        "module": module,
        "refType": m.ref_type,
        "refId": m.ref_id,
        "to": mail.parse_addresses(m.to_emails) or mail.parse_addresses(m.recipient_email),
        "cc": mail.parse_addresses(m.cc_emails),
        "bcc": mail.parse_addresses(m.bcc_emails),
        "recipientName": m.recipient_name,
        "subject": m.subject,
        "status": m.status,
        "error": m.error_message,
        "isManual": m.is_manual,
        "automatic": m.automatic,
        "attachmentCount": len(names),
        "attachmentNames": names,
        "sentBy": sent_by,
        "createdAt": m.created_at.isoformat() if m.created_at else None,
        "resendOf": m.resend_of_id,
        # additive
        "employeeId": m.employee_id,
        "jobId": m.job_id,
    }


def _summary(qs) -> dict:
    counts = {"sent": 0, "failed": 0, "blocked": 0}
    for row in qs.order_by().values("status").annotate(n=Count("id")):
        counts[row["status"]] = counts.get(row["status"], 0) + row["n"]
    counts["total"] = sum(counts.values())
    return counts


@api_view(["GET"])
@require_hr
def emails_view(request: Request) -> Response:
    try:
        p = request.query_params
        qs = _logs(request, p.get("module") or "")
        if p.get("refType"):
            qs = qs.filter(ref_type=p["refType"])
        if p.get("refId") not in (None, ""):
            qs = qs.filter(ref_id=_int(p["refId"]))
        q = (p.get("q") or "").strip()
        if q:
            qs = qs.filter(
                Q(recipient_email__icontains=q)
                | Q(to_emails__icontains=q)
                | Q(recipient_name__icontains=q)
                | Q(subject__icontains=q)
            )
        manual = (p.get("manual") or "").strip().lower()
        if manual in ("1", "true", "yes"):
            qs = qs.filter(is_manual=True)
        elif manual in ("0", "false", "no"):
            qs = qs.filter(is_manual=False)
        summary = _summary(qs)
        if p.get("status"):
            qs = qs.filter(status=p["status"])
        page, size = _page(request)
    except HrAutomationError as exc:
        return _refusal(exc)
    qs = qs.select_related("sent_by").order_by("-created_at", "-id")
    total = qs.count()
    rows = qs[(page - 1) * size : page * size]
    return Response(
        {"items": [email_row(m) for m in rows], "page": page, "pageSize": size, "total": total, "summary": summary}
    )


def _log_for(request: Request, pk: int):
    log = _logs(request).select_related("sent_by", "employee").filter(pk=pk).first()
    if log is None:
        raise HrAutomationError("Email not found.", "not_found", 404)
    return log


@api_view(["GET"])
@require_hr
def email_detail_view(request: Request, pk: int) -> Response:
    try:
        log = _log_for(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    company = email_service.company_name(mail.smtp_account(request, log.employee))
    body = email_row(log)
    body.update(
        {
            "text": log.message_text,
            "html": log.message_html or (mail.html_from_text(log.message_text, company) if log.message_text else ""),
            "attachments": [
                {"id": a.id, "filename": a.filename, "contentType": a.content_type, "size": a.size}
                for a in log.attachments.all()
            ],
            "resends": [
                {"id": r.id, "status": r.status, "createdAt": r.created_at.isoformat() if r.created_at else None}
                for r in log.resends.order_by("created_at", "id")
            ],
        }
    )
    return Response(body)


@api_view(["GET"])
@require_hr
def email_attachment_view(request: Request, pk: int, aid: int):
    try:
        log = _log_for(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    attachment = log.attachments.filter(pk=aid).first()
    if attachment is None or not attachment.file:
        return Response({"error": "Attachment not found.", "code": "not_found"}, status=404)
    response = FileResponse(
        attachment.file.open("rb"),
        as_attachment=True,
        filename=attachment.filename,
        content_type=attachment.content_type or "application/octet-stream",
    )
    return response


@api_view(["POST"])
@require_hr
def email_preview_view(request: Request) -> Response:
    data = _data(request)
    try:
        ref_type = str(data.get("refType") or "").strip()
        ref_id = _int(data.get("refId"))
        _check_ref(request, ref_type, ref_id)
        employee = _employee(request, data.get("employeeId")) or _ref_employee(request, ref_type, ref_id)
        result = mail.preview(
            module=_module(data.get("module")),
            ref_type=ref_type,
            ref_id=ref_id,
            subject=data.get("subject"),
            body=data.get("body"),
            heading=data.get("heading") or "",
            employee=employee,
            company=email_service.company_name(mail.smtp_account(request, employee)),
            include_salary=variables.salary_visible(request),
        )
    except HrAutomationError as exc:
        return _refusal(exc)
    return Response(result)


def _send_reply(log) -> Response:
    if log.status == email_service.EMAIL_SENT:
        return Response({"log": email_row(log)}, status=201)
    code = "email_blocked" if log.status == email_service.EMAIL_BLOCKED else "email_failed"
    status = getattr(log, "http_status", None) or (400 if code == "email_blocked" else 502)
    return Response(
        {
            "error": f"Not sent: {log.error_message or 'the email could not be sent.'}",
            "code": code,
            "log": email_row(log),
        },
        status=status,
    )


@api_view(["POST"])
@parser_classes([MultiPartParser, FormParser, JSONParser])
@require_hr
def email_compose_view(request: Request) -> Response:
    from ..models import EmailMessageLog

    data = _data(request)
    try:
        ref_type = str(data.get("refType") or "").strip()
        ref_id = _int(data.get("refId"))
        _check_ref(request, ref_type, ref_id)
        employee = _employee(request, data.get("employeeId")) or _ref_employee(request, ref_type, ref_id)
        log = mail.compose_send(
            request=request,
            to=_list(data, "to"),
            cc=_list(data, "cc"),
            bcc=_list(data, "bcc"),
            subject=data.get("subject"),
            body=data.get("body"),
            module=_module(data.get("module")),
            ref_type=ref_type,
            ref_id=ref_id,
            employee=employee,
            letter_ids=_list(data, "letterIds"),
            uploads=request.FILES.getlist("files") + request.FILES.getlist("files[]"),
            heading=data.get("heading") or "",
        )
    except HrAutomationError as exc:
        return _refusal(exc)
    return _send_reply(_reloaded(EmailMessageLog, log))


def _reloaded(model, log):
    """The stored row (with its kept attachments) for email_row, keeping the send's status code (400 refused, 502 the mail
    server said no, 500 the email could not be prepared)."""
    status = getattr(log, "http_status", None)
    log = model.objects.select_related("sent_by").prefetch_related("attachments").get(pk=log.pk)
    log.http_status = status
    return log


@api_view(["POST"])
@require_hr
def email_resend_view(request: Request, pk: int) -> Response:
    from ..models import EmailMessageLog

    data = _data(request)
    try:
        original = _log_for(request, pk)
        to = _list(data, "to") if "to" in data else None
        cc = _list(data, "cc") if "cc" in data else None
        new = mail.resend(original, request=request, to=to, cc=cc)
    except HrAutomationError as exc:
        return _refusal(exc)
    return _send_reply(_reloaded(EmailMessageLog, new))


# ─────────────────────────── stats ───────────────────────────


def _provider(ps) -> str:
    if email_service.smtp_missing_reason(ps):
        return "Not configured"
    host = (ps.smtp_host or "").lower()
    return "Google Workspace SMTP" if ("gmail" in host or "google" in host) else "SMTP"


@api_view(["GET"])
@require_hr
def stats_view(request: Request) -> Response:
    from ..models import AutomationJob as J
    from ..models import EmailSettings

    module = request.query_params.get("module") or ""
    qs = _logs(request, module)
    counts = _summary(qs)
    jobs = J.objects.all() if not module or module == "all" else J.objects.filter(module=module)
    job_counts = {row["status"]: row["n"] for row in jobs.order_by().values("status").annotate(n=Count("id"))}

    today = timezone.now().astimezone(FACTORY_TZ).date()
    start = datetime.combine(today - timedelta(days=6), time.min, tzinfo=FACTORY_TZ)
    days = {today - timedelta(days=i): {"sent": 0, "failed": 0} for i in range(6, -1, -1)}
    for m in qs.filter(created_at__gte=start, status__in=["sent", "failed"]).values("created_at", "status"):
        day = m["created_at"].astimezone(FACTORY_TZ).date()
        if day in days:
            days[day][m["status"]] += 1

    ps = mail.smtp_account(request)
    block = email_service.sending_block_reason(ps)
    switches = EmailSettings.get()
    if block is None and not switches.emails_enabled:
        block = "All emails are switched off on the Gmail Control page."
    column = catalog.MODULE_SWITCHES.get(module)
    if block is None and column and not getattr(switches, column, True):
        block = f"{catalog.MODULES.get(module, module)} emails are switched off on the Gmail Control page."
    return Response(
        {
            "sent": counts["sent"],
            "failed": counts["failed"],
            "blocked": counts["blocked"],
            "scheduled": job_counts.get(J.STATUS_SCHEDULED, 0),
            "cancelled": job_counts.get(J.STATUS_CANCELLED, 0),
            "last7Days": [{"date": d.isoformat(), **v} for d, v in days.items()],
            "provider": _provider(ps),
            "sendingAllowed": block is None,
            "blockReason": block,
            # additive
            "total": counts["total"],
            "queue": {status: job_counts.get(status, 0) for status in J.STATUSES},
        }
    )


# ─────────────────────────── the queue ───────────────────────────


@api_view(["GET"])
@require_hr
def queue_view(request: Request) -> Response:
    from ..models import AutomationJob as J

    p = request.query_params
    try:
        qs = J.objects.all()
        if p.get("module") and p["module"] != "all":
            qs = qs.filter(module=p["module"])
        if p.get("refType"):
            qs = qs.filter(ref_type=p["refType"])
        if p.get("refId") not in (None, ""):
            qs = qs.filter(ref_id=_int(p["refId"]))
        if p.get("status"):
            qs = qs.filter(status__in=[s for s in p["status"].split(",") if s])
        page, size = _page(request)
    except HrAutomationError as exc:
        return _refusal(exc)
    qs = qs.order_by("due_at", "id")
    total = qs.count()
    return Response(
        {
            "items": [queue.job_json(j) for j in qs[(page - 1) * size : page * size]],
            "total": total,
            "page": page,
            "pageSize": size,
        }
    )


def _job_action(request: Request, pk: int, fn, audit: str) -> Response:
    from ..models import AutomationJob

    job = AutomationJob.objects.filter(pk=pk).first()
    if job is None:
        return Response({"error": "Queued email not found.", "code": "not_found"}, status=404)
    by = get_hr_display_name(request)
    try:
        job = fn(job, by)
    except HrAutomationError as exc:
        return _refusal(exc)
    log_action(
        request,
        audit,
        "hr_automation",
        record_id=job.pk,
        description=f"Queued email {job.event_key} ({catalog.label(job.email_type)}): {audit.replace('_', ' ')}",
    )
    return Response(queue.job_json(job))


@api_view(["POST"])
@require_hr
def queue_cancel_view(request: Request, pk: int) -> Response:
    reason = str(_data(request).get("reason") or "")
    return _job_action(request, pk, lambda job, by: queue.cancel_job(job, reason, by), "queue_cancel")


@api_view(["POST"])
@require_hr
def queue_send_now_view(request: Request, pk: int) -> Response:
    return _job_action(request, pk, queue.send_now, "queue_send_now")


@api_view(["POST"])
@require_hr
def queue_retry_view(request: Request, pk: int) -> Response:
    return _job_action(request, pk, queue.retry, "queue_retry")


# ─────────────────────────── variables ───────────────────────────


@api_view(["GET"])
@require_hr
def variables_view(request: Request) -> Response:
    module = request.query_params.get("module") or ""
    ref_type = request.query_params.get("refType") or ""
    return Response(variables.catalog(module, ref_type, include_salary=variables.salary_visible(request)))


# ─────────────────────────── letter templates ───────────────────────────


@api_view(["GET", "POST"])
@require_hr
def letter_templates_view(request: Request) -> Response:
    from ..models import LetterTemplate

    if request.method == "POST":
        try:
            tpl = letters.create_template(_data(request), get_hr_display_name(request))
        except HrAutomationError as exc:
            return _refusal(exc)
        log_action(
            request,
            "letter_template_create",
            "hr_automation",
            record_id=tpl.pk,
            description=f"Letter template {tpl.module}/{tpl.key} created",
        )
        return Response(letters.template_json(tpl, body=True), status=201)
    letters.ensure_defaults()
    qs = LetterTemplate.objects.all()
    module = request.query_params.get("module") or ""
    if module and module != "all":
        qs = qs.filter(module=module)
    return Response([letters.template_json(t) for t in qs.order_by("module", "name", "id")])


def _template(pk: int):
    from ..models import LetterTemplate

    tpl = LetterTemplate.objects.filter(pk=pk).first()
    if tpl is None:
        raise HrAutomationError("Letter template not found.", "not_found", 404)
    return tpl


@api_view(["GET", "PUT", "DELETE"])
@require_hr
def letter_template_view(request: Request, pk: int) -> Response:
    try:
        tpl = _template(pk)
        if request.method == "GET":
            return Response(letters.template_json(tpl, body=True))
        if request.method == "DELETE":
            label = f"{tpl.module}/{tpl.key}"
            letters.delete_template(tpl)
            log_action(
                request, "letter_template_delete", "hr_automation", record_id=pk, description=f"Letter template {label}"
            )
            return Response(status=204)
        before = tpl.version
        tpl = letters.update_template(tpl, _data(request), get_hr_display_name(request))
    except HrAutomationError as exc:
        return _refusal(exc)
    log_action(
        request,
        "letter_template_update",
        "hr_automation",
        record_id=tpl.pk,
        description=f"Letter template {tpl.module}/{tpl.key} saved"
        + (f" (version {tpl.version})" if tpl.version != before else ""),
    )
    return Response(letters.template_json(tpl, body=True))


@api_view(["GET"])
@require_hr
def letter_template_versions_view(request: Request, pk: int) -> Response:
    try:
        tpl = _template(pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    return Response([letters.version_json(v) for v in tpl.versions.order_by("-version", "-id")])


@api_view(["POST"])
@require_hr
def letter_template_preview_view(request: Request, pk: int):
    """The letter as it would print, from the unsaved title / text when given: the record's values, else samples."""
    data = _data(request)
    try:
        tpl = _template(pk)
        ref_type = str(data.get("refType") or "").strip()
        ref_id = _int(data.get("refId"))
        _check_ref(request, ref_type, ref_id)
        if ref_type and ref_id is not None:
            values = variables.context(tpl.module, ref_type, ref_id)
            if not variables.salary_visible(request):
                values = variables.without_salary(values)
        else:
            values = variables.sample_values(tpl.module, ref_type or "test")
        body = data.get("body") if data.get("body") not in (None, "") else tpl.body
        title = data.get("title") if data.get("title") not in (None, "") else (tpl.title or tpl.name)
        if len(str(body)) > letters.BODY_MAX:
            raise HrAutomationError(f"The letter text must be at most {letters.BODY_MAX} characters.", "body")
        year = timezone.now().astimezone(FACTORY_TZ).year
        pdf = letters.build_pdf(
            str(title),
            str(body),
            values,
            f"{letters.ref_key(tpl, year)}/PREVIEW",
            doc_type=letters.doc_type_for(tpl.module, tpl.key),
        )
    except HrAutomationError as exc:
        return _refusal(exc)
    response = HttpResponse(pdf, content_type="application/pdf")
    response["Content-Disposition"] = f'inline; filename="{tpl.key}_preview.pdf"'
    return response


# ─────────────────────────── issued letters ───────────────────────────


def _letters_qs(request: Request):
    from ..models import IssuedLetter

    qs = IssuedLetter.objects.select_related("template")
    branch = get_branch_scope(request)
    if branch is not None:
        qs = qs.filter(Q(employee__isnull=True) | Q(employee__branch_id=branch))
    return qs


@api_view(["GET", "POST"])
@require_hr
def letters_view(request: Request) -> Response:
    if request.method == "POST":
        return _issue_letter(request)
    p = request.query_params
    try:
        qs = _letters_qs(request)
        if p.get("module") and p["module"] != "all":
            qs = qs.filter(module=p["module"])
        if p.get("refType"):
            qs = qs.filter(ref_type=p["refType"])
        if p.get("refId") not in (None, ""):
            qs = qs.filter(ref_id=_int(p["refId"]))
        if p.get("employeeId") not in (None, ""):
            qs = qs.filter(employee_id=_int(p["employeeId"]))
    except HrAutomationError as exc:
        return _refusal(exc)
    return Response([letters.letter_json(x) for x in qs.order_by("-issued_at", "-id")[:500]])


def _issue_letter(request: Request) -> Response:
    """POST letters {templateId, refType, refId, employeeId?, values?}: issue a letter now (additive; phases 2 and 3 issue
    from their own steps). Values = the record's variables, with HR's `values` on top (e.g. probation_period)."""
    data = _data(request)
    try:
        tpl = _template(_int(data.get("templateId")) or 0)
        _salary_refusal(request, tpl)
        ref_type = str(data.get("refType") or "").strip()
        ref_id = _int(data.get("refId"))
        _check_ref(request, ref_type, ref_id)
        employee = _employee(request, data.get("employeeId"))
        if employee is None and ref_type == "employee" and ref_id is not None:
            employee = _employee(request, ref_id)
        if not ref_type and employee is None:
            raise HrAutomationError("Choose the record the letter is for.", "ref")
        values = mail.values_for(tpl.module, ref_type, ref_id, employee) if ref_type or employee else {}
        extra = data.get("values") if isinstance(data.get("values"), dict) else {}
        values.update({str(k): "" if v is None else str(v) for k, v in extra.items()})
        letter = letters.issue(
            tpl,
            module=tpl.module,
            ref_type=ref_type or "employee",
            ref_id=ref_id if ref_type else employee.pk,
            values=values,
            employee=employee,
            issued_by=get_hr_display_name(request),
        )
    except HrAutomationError as exc:
        return _refusal(exc)
    log_action(
        request,
        "letter_issue",
        "hr_automation",
        record_id=letter.pk,
        description=f"Letter {letter.ref_no} ({letter.title}) issued",
    )
    letter.refresh_from_db()
    return Response(letters.letter_json(letter), status=201)


def _letter(request: Request, pk: int):
    letter = _letters_qs(request).filter(pk=pk).first()
    if letter is None:
        raise HrAutomationError("Letter not found.", "not_found", 404)
    return letter


def _uses_salary(template) -> bool:
    """A letter template that carries salary figures: marked salary-related, or its text uses a salary variable."""
    if template is None:
        return False
    names = set(variables.used(f"{template.title or ''}\n{template.body or ''}"))
    return bool(template.salary_related or names & variables.SALARY_VARIABLES)


def _salary_refusal(request: Request, template) -> None:
    """Raise 403 salary_hidden when `template` carries salary figures and this HR account may not see salaries (lead
    review 2026-11-28: the profile's salary switch AND Salary or Payroll access, variables.salary_visible)."""
    if _uses_salary(template) and not variables.salary_visible(request):
        raise HrAutomationError(
            "This letter shows salary figures, and your account has no salary access.", "salary_hidden", 403
        )


@api_view(["GET"])
@require_hr
def letter_pdf_view(request: Request, pk: int):
    try:
        letter = _letter(request, pk)
        _salary_refusal(request, letter.template)
    except HrAutomationError as exc:
        return _refusal(exc)
    if not letter.pdf:
        return Response({"error": "This letter has no PDF.", "code": "not_found"}, status=404)
    return FileResponse(
        letter.pdf.open("rb"),
        as_attachment=request.query_params.get("download") in ("1", "true"),
        filename=mail.letter_filename(letter),
        content_type="application/pdf",
    )


@api_view(["POST"])
@require_hr
def letter_revoke_view(request: Request, pk: int) -> Response:
    try:
        letter = letters.revoke(_letter(request, pk), _data(request).get("reason"), by=get_hr_display_name(request))
    except HrAutomationError as exc:
        return _refusal(exc)
    log_action(
        request, "letter_revoke", "hr_automation", record_id=letter.pk, description=f"Letter {letter.ref_no} revoked"
    )
    return Response(letters.letter_json(letter))


# ─────────────────────────── activity ───────────────────────────


@api_view(["GET"])
@require_hr
def activity_view(request: Request) -> Response:
    p = request.query_params
    try:
        ref_type = p.get("refType") or ""
        ref_id = _int(p.get("refId"))
        _check_ref(request, ref_type, ref_id)
    except HrAutomationError as exc:
        return _refusal(exc)
    rows = activity.entries(p.get("module") or "", ref_type, ref_id)
    return Response([activity.entry_json(e) for e in rows])


# ─────────────────────────── settings ───────────────────────────

LIMITS = {
    "retryMinutes": ("retry_minutes", 1, 1440),
    "maxAttempts": ("max_attempts", 1, 10),
    "portalLinkDays": ("portal_link_days", 1, 60),
    "otpMinutes": ("otp_minutes", 2, 60),
    "otpMaxAttempts": ("otp_max_attempts", 3, 10),
    "sessionHours": ("session_hours", 1, 72),
}
_HHMM = re.compile(r"^([01]?\d|2[0-3]):([0-5]\d)$")


def _hhmm(value) -> str | None:
    return value.strftime("%H:%M") if value else None


def settings_json(request: Request) -> dict:
    from ..models import EmailSettings, HrAutomationSettings

    row = HrAutomationSettings.get()
    switches = EmailSettings.get()
    return {
        "queueEnabled": row.queue_enabled,
        "retryMinutes": row.retry_minutes,
        "maxAttempts": row.max_attempts,
        "sendingHoursStart": _hhmm(row.sending_hours_start),
        "sendingHoursEnd": _hhmm(row.sending_hours_end),
        "portalLinkDays": row.portal_link_days,
        "otpMinutes": row.otp_minutes,
        "otpMaxAttempts": row.otp_max_attempts,
        "sessionHours": row.session_hours,
        "defaultCc": row.default_cc,
        "hrNotifyEmails": row.hr_notify_emails,
        "updatedBy": row.updated_by or None,
        "updatedAt": row.updated_at.isoformat() if row.updated_at else None,
        # additive: the Gmail Control module switches of these modules, the limits, and whether this login may change them
        "onboardingEmailsEnabled": switches.onboarding_emails_enabled,
        "offboardingEmailsEnabled": switches.offboarding_emails_enabled,
        "limits": {key: {"min": lo, "max": hi} for key, (_attr, lo, hi) in LIMITS.items()},
        "canChange": _may(request, SETTINGS_KEY) and get_branch_scope(request) is None,
    }


def _flag(value, key: str) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str) and value.strip().lower() in ("true", "false", "1", "0"):
        return value.strip().lower() in ("true", "1")
    raise HrAutomationError(f"{key} must be true or false.", key, field=key)


@api_view(["GET", "PUT"])
@require_hr
def settings_view(request: Request) -> Response:
    from ..models import EmailSettings, HrAutomationSettings

    if request.method == "GET":
        return Response(settings_json(request))
    data = _data(request)
    try:
        if not _may(request, SETTINGS_KEY):
            raise HrAutomationError("You may only view these settings.", "permission_denied", 403)
        _company_wide(request)
        fields: dict = {}
        if "queueEnabled" in data:
            fields["queue_enabled"] = _flag(data["queueEnabled"], "queueEnabled")
        for key, (attr, lo, hi) in LIMITS.items():
            if key in data:
                try:
                    value = int(str(data[key]).strip())
                except ValueError:
                    value = lo - 1
                if not lo <= value <= hi:
                    raise HrAutomationError(f"{key} must be between {lo} and {hi}.", key, field=key)
                fields[attr] = value
        for key, attr in (("sendingHoursStart", "sending_hours_start"), ("sendingHoursEnd", "sending_hours_end")):
            if key in data:
                raw = str(data[key] or "").strip()
                if not raw:
                    fields[attr] = None
                    continue
                match = _HHMM.match(raw)
                if not match:
                    raise HrAutomationError(f"{key} must be a time like 09:00.", key, field=key)
                fields[attr] = time(int(match.group(1)), int(match.group(2)))
        row = HrAutomationSettings.get()
        start = fields.get("sending_hours_start", row.sending_hours_start)
        end = fields.get("sending_hours_end", row.sending_hours_end)
        if (start is None) != (end is None):
            raise HrAutomationError("Set both sending hours, or leave both empty (any time).", "sendingHours")
        if start is not None and start == end:
            raise HrAutomationError("The sending hours must start and end at different times.", "sendingHours")
        for key, attr in (("defaultCc", "default_cc"), ("hrNotifyEmails", "hr_notify_emails")):
            if key in data:
                addresses = mail.clean_addresses(_list(data, key), key)
                if len(addresses) > 20:
                    raise HrAutomationError(f"{key}: at most 20 addresses.", key, field=key)
                fields[attr] = mail.join_addresses(addresses)
        switches = {}
        for key, attr in (
            ("onboardingEmailsEnabled", "onboarding_emails_enabled"),
            ("offboardingEmailsEnabled", "offboarding_emails_enabled"),
        ):
            if key in data:
                switches[attr] = _flag(data[key], key)
    except HrAutomationError as exc:
        return _refusal(exc)
    for attr, value in fields.items():
        setattr(row, attr, value)
    row.updated_by = get_hr_display_name(request)
    row.save()
    if switches:
        email_settings = EmailSettings.get()
        for attr, value in switches.items():
            setattr(email_settings, attr, value)
        email_settings.save()
    log_action(
        request,
        "update",
        "hr_automation",
        record_id=row.pk,
        description="HR Automation settings saved",
        new_values={k: (v.strftime("%H:%M") if isinstance(v, time) else v) for k, v in {**fields, **switches}.items()},
    )
    return Response(settings_json(request))


# ─────────────────────────── the test portal ───────────────────────────


@api_view(["POST"])
@require_hr
def portal_test_link_view(request: Request) -> Response:
    """POST portal-test-link {email}: a "test" portal link to try the one-time-code screens (nothing is emailed but the
    code itself). Answers the address to open: {url, expiresAt, email}."""
    data = _data(request)
    by = get_hr_display_name(request)
    try:
        link, token = portal.issue_link(
            "test",
            "test",
            mail.hr_user_id(request),
            data.get("email"),
            created_by=by,
            days=1,
        )
    except HrAutomationError as exc:
        return _refusal(exc)
    log_action(
        request, "portal_test_link", "hr_automation", record_id=link.pk, description=f"Test portal link {link.email}"
    )
    return Response(
        {
            "url": portal.public_url(request, "test", token),
            "expiresAt": link.expires_at.isoformat(),
            "email": link.email,
        },
        status=201,
    )


# ─────────────────────────── the public portal ───────────────────────────


def _public(fn):
    def run(*args, **kwargs):
        try:
            response = fn(*args, **kwargs)
        except HrAutomationError as exc:
            response = _refusal(exc)
            if exc.extra.get("retryAfterSeconds"):
                response["Retry-After"] = str(exc.extra["retryAfterSeconds"])
        response["Cache-Control"] = "no-store"
        response["X-Robots-Tag"] = "noindex, nofollow"
        response["Referrer-Policy"] = "no-referrer"
        return response

    run.__name__ = fn.__name__
    run.__doc__ = fn.__doc__
    return run


def _purpose(purpose: str) -> str:
    # the address spelling of a purpose is accepted too (Phase 3: /api/portal/exit-clearance/<token> = exit_clearance)
    purpose = str(purpose or "").replace("-", "_")
    if purpose not in portal.PURPOSES:
        raise HrAutomationError("This link is not valid.", "link_invalid", 404)
    return purpose


@api_view(["GET"])
@_public
def portal_view(request: Request, purpose: str, token: str) -> Response:
    portal.throttle(request, token, "open")
    link = portal.link_for(token, _purpose(purpose), touch=True)
    return Response(
        {
            "purpose": link.purpose,
            "email": portal.mask_email(link.email),
            "expiresAt": link.expires_at.isoformat(),
            "otpRequired": portal.otp_required(link.purpose),
            "verified": portal.find_session(request, link) is not None,
            "company": portal.company_json(),
        }
    )


@api_view(["POST"])
@_public
def portal_otp_view(request: Request, purpose: str, token: str) -> Response:
    portal.throttle(request, token, "otp")
    link = portal.link_for(token, _purpose(purpose))
    return Response(portal.send_otp(link, request))


@api_view(["POST"])
@_public
def portal_verify_view(request: Request, purpose: str, token: str) -> Response:
    portal.throttle(request, token, "verify")
    link = portal.link_for(token, _purpose(purpose))
    session, raw = portal.verify_otp(link, _data(request).get("code"), request)
    return Response({"session": raw, "expiresAt": session.expires_at.isoformat()})


@api_view(["POST"])
@_public
def portal_logout_view(request: Request, purpose: str, token: str) -> Response:
    portal.throttle(request, token, "logout")
    link = portal.link_for(token, _purpose(purpose))
    return Response({"loggedOut": portal.logout(request, link)})
