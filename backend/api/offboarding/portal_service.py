"""The external sides of Staff Offboarding, each opened with an e-mailed link + one-time code (hr_automation/portal.py):

the employee's exit portal (purpose offboarding, /offboarding/<token>): status and approvals, the last working day,
    the handover form, clearance progress (statuses only), the confidential exit interview, personal contact
    verification (a code to the new email), the settlement summary (their own figures, once approved), their
    documents, a query to HR, a withdrawal request. It keeps working after the separation (the employee is inactive):
    the link + code are the key, for Settings' exit portal validity, renewable by HR.
a department's clearance (purpose exit_clearance, /exit-clearance/<token>): the employee's name / code / department /
    last working day and the department's task(s), decided Cleared / Pending / Issue found / Not applicable.
an external settlement reviewer (purpose settlement_review, /settlement-review/<token>): the settlement and
    approve / send back at their chain step.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import datetime, timedelta

from django.conf import settings as dj_settings
from django.utils import timezone

from .. import approval_workflow as approval
from .. import email_service
from ..hr_automation import activity, portal
from ..hr_automation.errors import HrAutomationError
from ..unit_labels import unit_label
from . import automation, records, services
from . import constants as C
from . import settlement as settle

CODE_MINUTES = 15
CODE_ATTEMPTS = 5
QUERY_SUBJECT_MAX, QUERY_MESSAGE_MAX = 150, 3000


def now():
    return timezone.now()


def resignation_for(link):
    from ..models import ResignationRequest

    r = None
    if link.ref_type == C.REF_TYPE:
        r = (
            ResignationRequest.objects.select_related(
                "employee__department", "employee__designation", "employee__branch"
            )
            .filter(pk=link.ref_id)
            .first()
        )
    if r is None or r.offboarding_stage in ("rejected", "withdrawn") or r.withdrawn_at:
        raise HrAutomationError("This exit portal is closed. Please contact HR.", "link_revoked", 410)
    return r


def task_for(link):
    from ..models import ExitClearanceTask

    task = None
    if link.ref_type == C.CLEARANCE_REF_TYPE:
        task = (
            ExitClearanceTask.objects.select_related(
                "resignation__employee__department", "resignation__employee__designation"
            )
            .filter(pk=link.ref_id)
            .first()
        )
    if task is None or task.resignation.withdrawn_at or task.resignation.offboarding_stage in ("rejected", "withdrawn"):
        raise HrAutomationError("This clearance link is closed. Please contact HR.", "link_revoked", 410)
    return task


def settlement_for(link):
    from ..models import FinalSettlement

    s = None
    if link.ref_type == C.REVIEW_REF_TYPE:
        s = FinalSettlement.objects.select_related("resignation__employee__department").filter(pk=link.ref_id).first()
    if s is None:
        raise HrAutomationError("This review link is closed.", "link_revoked", 410)
    return s


def _employee_block(r) -> dict:
    emp = r.employee
    return {
        "name": records.person_name(emp),
        "firstName": emp.first_name or "",
        "code": emp.employee_code,
        "designation": emp.designation.title if emp.designation_id and emp.designation else None,
        "department": emp.department.name if emp.department_id and emp.department else None,
        "unit": unit_label(emp.branch) if emp.branch_id else None,
    }


# ─────────────────────────── the employee's exit portal ───────────────────────────


def _approvals(r) -> list[dict]:
    progress = approval.progress(C.WORKFLOW, r)
    out = [
        {"label": step.get("longLabel") or step.get("label") or "", "state": step.get("state"), "at": step.get("at")}
        for step in progress.get("steps") or []
    ]
    if r.md_status:
        out.append(
            {
                "label": "Management",
                "state": {"pending": "pending", "approved": "approved", "rejected": "rejected"}.get(
                    r.md_status, "waiting"
                ),
                "at": records.iso(r.md_at),
            }
        )
    return out


def _handover_json(r) -> dict:
    h = records.one(r, "handover")
    locked = bool(h and h.hod_acknowledged_at) or bool(r.separated_at)
    return {
        "summary": h.summary if h else "",
        "items": list(h.items or []) if h else [],
        "submittedAt": records.iso(h.submitted_at) if h else None,
        "hodAcknowledged": bool(h and h.hod_acknowledged_at),
        "hodAcknowledgedAt": records.iso(h.hod_acknowledged_at) if h else None,
        "editable": bool(r.accepted_at) and not locked,
        "itemStatuses": list(C.HANDOVER_ITEM_STATUSES),
    }


def _interview_json(r) -> dict:
    s = records.settings_row()
    i = records.one(r, "exit_interview")
    submitted = bool(i and i.submitted_at)
    return {
        "enabled": s.exit_interview_enabled,
        "available": s.exit_interview_enabled and bool(r.accepted_at) and not submitted,
        "submitted": submitted,
        "submittedAt": records.iso(i.submitted_at) if i else None,
        "ratings": [{"key": k, "label": label} for k, label in C.RATINGS],
        "reasons": [{"key": k, "label": label} for k, label in C.EXIT_REASONS],
        "confidentialNote": (
            "Your answers are confidential: only authorised HR staff read them, and they are never a condition for your "
            "salary or your documents."
        ),
    }


def _settlement_json(r) -> dict:
    """The employee's own figures, once management approved them (a draft is never shown)."""
    s = records.settlement_of(r)
    if s is None:
        return {"status": None, "statusLabel": "Not prepared yet", "visible": False}
    visible = s.status in ("management_approved", "paid", "closed") or (settle.approved(s) and s.status != "draft")
    out = {
        "status": s.status,
        "statusLabel": C.SETTLEMENT_LABEL.get(s.status, s.status),
        "visible": visible,
        "wagesDueDate": records.iso(s.wages_due_date),
        "paidAt": records.iso(s.paid_at),
        "paymentMode": (s.payment_mode or "").replace("_", " ") or None,
        "paymentRef": s.payment_ref or None,
    }
    if visible:
        out["items"] = [
            {"kind": i.kind, "label": i.label, "amount": float(i.amount)}
            for i in s.items.filter(confirmed=True).order_by("sort", "id")
        ]
        out["totals"] = {
            "earnings": float(s.total_earnings),
            "deductions": float(s.total_deductions),
            "net": float(s.net_amount),
        }
    return out


def _queries(r) -> list[dict]:
    rows = activity.entries(C.MODULE, C.REF_TYPE, r.pk, limit=50)
    return [
        {"subject": (e.data or {}).get("subject") or e.title, "sentAt": records.iso(e.created_at)}
        for e in rows
        if e.event == "query_sent"
    ]


def state(r) -> dict:
    records.refresh_stage(r)
    letters = records.active_letters(r)
    summary = records.clearance_summary(records.clearance_tasks(r))
    end = records.effective_lwd(r)
    contact = r.contact_verification or {}
    pending_email = (
        contact.get("email") if contact.get("expiresAt") and contact.get("expiresAt") > now().isoformat() else None
    )
    return {
        "employee": _employee_block(r),
        "resignation": {
            "refNo": r.ref_no,
            "submittedOn": records.iso(records.submitted_on(r)),
            "reason": r.reason,
            "status": r.status,
            "stage": r.offboarding_stage,
            "stageLabel": C.STAGE_LABEL.get(r.offboarding_stage, r.offboarding_stage),
            "approvals": _approvals(r),
            "accepted": bool(r.accepted_at),
            "acceptedAt": records.iso(r.accepted_at),
            "requestedLwd": records.iso(r.requested_lwd),
            "lastWorkingDate": records.iso(end),
            "lwdConfirmed": bool(r.accepted_at and r.confirmed_lwd),
            "noticeDays": r.notice_days,
            "separated": bool(r.separated_at),
            "separatedAt": records.iso(r.separated_at),
            "withdrawalRequested": bool(r.withdrawal_requested_at),
            "canRequestWithdrawal": not r.separated_at and not r.withdrawal_requested_at,
        },
        "handover": _handover_json(r),
        "clearance": {
            "total": summary["total"],
            "cleared": summary["cleared"] + summary["notApplicable"],
            "pending": summary["pending"],
            "percent": summary["percent"],
            "items": [
                {"label": t["label"], "status": t["status"], "statusLabel": t["statusLabel"]} for t in summary["items"]
            ],
        },
        "interview": _interview_json(r),
        "contact": {
            "personalEmail": r.personal_email or "",
            "personalPhone": r.personal_phone or "",
            "verified": bool(r.personal_email_verified_at),
            "verifiedAt": records.iso(r.personal_email_verified_at),
            "pendingEmail": portal.mask_email(pending_email) if pending_email else None,
        },
        "settlement": _settlement_json(r),
        "documents": [
            {"id": x.pk, "title": x.title, "refNo": x.ref_no, "issuedAt": records.iso(x.issued_at)} for x in letters
        ],
        "queries": _queries(r),
        "hrContact": automation.hr_contact_text(),
    }


def save_handover(r, data):
    if not r.accepted_at:
        raise HrAutomationError("The handover form opens once your resignation is accepted.", "not_accepted", 409)
    if r.separated_at:
        raise HrAutomationError("You are already relieved: the handover is closed.", "locked", 423)
    services.save_handover(r, data, by=records.person_name(r.employee) or "Employee", via="portal")
    return r


def _bool(value):
    if value in (None, ""):
        return None
    if isinstance(value, bool):
        return value
    text = str(value).strip().lower()
    if text in ("true", "yes", "1"):
        return True
    if text in ("false", "no", "0"):
        return False
    raise HrAutomationError("Answer yes or no.", "answer")


def submit_interview(r, data):
    from ..models import ExitInterview

    s = records.settings_row()
    if not s.exit_interview_enabled:
        raise HrAutomationError("The exit interview is switched off.", "disabled", 409)
    if not r.accepted_at:
        raise HrAutomationError("The exit interview opens once your resignation is accepted.", "not_accepted", 409)
    existing = records.one(r, "exit_interview")
    if existing is not None and existing.submitted_at:
        raise HrAutomationError("You have already submitted your feedback. Thank you.", "already_submitted", 409)
    raw = data.get("ratings") if isinstance(data.get("ratings"), dict) else {}
    ratings, errors = {}, {}
    for key in C.RATING_KEYS:
        value = raw.get(key)
        if value in (None, ""):
            errors[key] = "Choose 1 to 5."
            continue
        try:
            number = int(value)
        except (TypeError, ValueError):
            number = 0
        if not 1 <= number <= 5:
            errors[key] = "Choose 1 to 5."
        else:
            ratings[key] = number
    if errors:
        raise HrAutomationError("Rate every question from 1 to 5.", "ratings", errors=errors)
    primary = str(data.get("primaryReason") or "").strip()
    if primary not in C.EXIT_REASON_KEYS:
        raise HrAutomationError("Choose your main reason for leaving.", "primaryReason", field="primaryReason")
    reasons = data.get("reasons") if isinstance(data.get("reasons"), list) else []
    reasons = [x for x in dict.fromkeys(str(x) for x in reasons) if x in C.EXIT_REASON_KEYS]
    interview, _ = ExitInterview.objects.get_or_create(resignation=r)
    interview.ratings = ratings
    interview.primary_reason = primary
    interview.reasons = reasons
    interview.suggestions = str(data.get("suggestions") or "").strip()[:3000]
    interview.would_rejoin = _bool(data.get("wouldRejoin"))
    interview.would_recommend = _bool(data.get("wouldRecommend"))
    interview.submitted_at = now()
    interview.submitted_via = "portal"
    interview.save()
    # the timeline says it was submitted, never what it says (confidential)
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        "interview_submitted",
        "Exit interview submitted",
        actor_type="employee",
        actor_name=records.person_name(r.employee),
    )
    return r


def _code_hash(r, code: str) -> str:
    key = str(dj_settings.SECRET_KEY or "portal").encode("utf-8")
    return hmac.new(key, f"exit-contact:{r.pk}:{code}".encode(), hashlib.sha256).hexdigest()


def save_contact(r, data, request):
    """{personalEmail, personalPhone}: the phone is saved; a new email gets a code (portal_otp email) and is kept only once
    {code} comes back. {code}: verifies the pending email."""
    from ..models import PayrollSettings, ResignationRequest

    if "code" in data and str(data.get("code") or "").strip():
        pending = r.contact_verification or {}
        if not pending.get("email"):
            raise HrAutomationError("Ask for a code first.", "otp_required")
        if int(pending.get("attempts") or 0) >= CODE_ATTEMPTS:
            raise HrAutomationError("Too many wrong codes. Ask for a new code.", "otp_locked", 423, attemptsLeft=0)
        try:
            expired = datetime.fromisoformat(pending.get("expiresAt")) <= now()
        except (TypeError, ValueError):
            expired = True
        if expired:
            raise HrAutomationError("This code has expired. Ask for a new one.", "otp_expired")
        code = "".join(ch for ch in str(data.get("code")) if ch.isdigit())
        if not hmac.compare_digest(pending.get("codeHash") or "", _code_hash(r, code)):
            pending["attempts"] = int(pending.get("attempts") or 0) + 1
            ResignationRequest.objects.filter(pk=r.pk).update(contact_verification=pending)
            left = max(0, CODE_ATTEMPTS - pending["attempts"])
            raise HrAutomationError(f"That code is not right. {left} attempt(s) left.", "otp_wrong", attemptsLeft=left)
        r.personal_email = pending["email"]
        r.personal_email_verified_at = now()
        r.contact_verification = None
        ResignationRequest.objects.filter(pk=r.pk).update(
            personal_email=r.personal_email,
            personal_email_verified_at=r.personal_email_verified_at,
            contact_verification=None,
            updated_at=now(),
        )
        activity.log(
            C.MODULE,
            C.REF_TYPE,
            r.pk,
            "contact_verified",
            "Personal email verified",
            actor_type="employee",
            actor_name=records.person_name(r.employee),
        )
        return {"verified": True}
    out = {}
    if "personalPhone" in data:
        phone = "".join(ch for ch in str(data.get("personalPhone") or "") if ch.isdigit() or ch == "+")[:20]
        if phone and len("".join(ch for ch in phone if ch.isdigit())) < 10:
            raise HrAutomationError("Enter a valid mobile number.", "personalPhone", field="personalPhone")
        r.personal_phone = phone
        ResignationRequest.objects.filter(pk=r.pk).update(personal_phone=phone, updated_at=now())
        out["phoneSaved"] = True
    if "personalEmail" in data:
        email = str(data.get("personalEmail") or "").strip()
        if not records.valid_email(email):
            raise HrAutomationError("Enter a valid email address.", "personalEmail", field="personalEmail")
        if r.personal_email_verified_at and email.lower() == (r.personal_email or "").lower():
            return {**out, "verified": True}
        pending = r.contact_verification or {}
        try:
            sent_at = datetime.fromisoformat(pending.get("sentAt")) if pending.get("sentAt") else None
        except (TypeError, ValueError):
            sent_at = None
        if sent_at and (now() - sent_at).total_seconds() < portal.OTP_RESEND_SECONDS:
            wait = portal.OTP_RESEND_SECONDS - int((now() - sent_at).total_seconds())
            raise HrAutomationError(
                f"A code was just sent. Ask again in {wait} seconds.", "otp_wait", 429, retryAfterSeconds=wait
            )
        code = f"{secrets.randbelow(10**portal.OTP_LENGTH):0{portal.OTP_LENGTH}d}"
        log = email_service.send_email(
            "portal_otp",
            to_email=email,
            params={"code": code, "minutes": str(CODE_MINUTES)},
            ps=PayrollSettings.get(),
            related_module=C.MODULE,
            ref_type=C.REF_TYPE,
            ref_id=r.pk,
        )
        portal._mask_code_in_log(log, code)
        if log is None or log.status != email_service.EMAIL_SENT:
            reason = (log.error_message if log is not None else "") or "The email could not be sent."
            raise HrAutomationError(f"We could not send the code: {reason}", "otp_not_sent", 502)
        pending = {
            "email": email,
            "codeHash": _code_hash(r, code),
            "sentAt": now().isoformat(),
            "expiresAt": (now() + timedelta(minutes=CODE_MINUTES)).isoformat(),
            "attempts": 0,
        }
        ResignationRequest.objects.filter(pk=r.pk).update(contact_verification=pending)
        r.contact_verification = pending
        out.update({"codeSent": True, "email": portal.mask_email(email), "expiresInMinutes": CODE_MINUTES})
    return out


def send_query(r, data, request):
    """The employee writes to HR: an email to HR's addresses (logged as a hand-written email of the resignation)."""
    from ..models import PayrollSettings

    subject = str(data.get("subject") or "").strip()
    message = str(data.get("message") or "").replace("\r\n", "\n").strip()
    if not subject or len(subject) > QUERY_SUBJECT_MAX:
        raise HrAutomationError(
            f"Write a subject (at most {QUERY_SUBJECT_MAX} characters).", "subject", field="subject"
        )
    if not message or len(message) > QUERY_MESSAGE_MAX:
        raise HrAutomationError(
            f"Write your message (at most {QUERY_MESSAGE_MAX} characters).", "message", field="message"
        )
    to = automation.hr_recipients()
    if not to:
        raise HrAutomationError("HR's email is not set up yet. Please call HR.", "no_hr_email", 409)
    emp = r.employee
    name = records.person_name(emp)
    reply = records.employee_email(r)
    body = (
        f"{name} ({emp.employee_code}, resignation {r.ref_no}) wrote from the Employee Exit Portal:\n\n{message}\n\n"
        f"Reply to: {reply or 'no email on record'}"
    )
    log = email_service.send_email(
        "hr_manual_email",
        to_email=to[0],
        extra_to=to[1:],
        params={"heading": "Exit portal query", "company_name": PayrollSettings.get().company_name or ""},
        ps=PayrollSettings.get(),
        recipient_name="HR",
        employee=emp,
        related_module=C.MODULE,
        ref_type=C.REF_TYPE,
        ref_id=r.pk,
        subject=f"Exit portal query: {subject} – {name} ({r.ref_no})",
        body=body,
        manual=True,
    )
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        "query_sent",
        f"Query to HR: {subject}",
        actor_type="employee",
        actor_name=name,
        detail=message[:500],
        data={"subject": subject, "logId": getattr(log, "pk", None), "status": getattr(log, "status", None)},
    )
    if log is None or log.status != email_service.EMAIL_SENT:
        raise HrAutomationError(
            "Your message could not be sent right now. Please try again later or call HR.", "query_not_sent", 502
        )
    return {"sent": True}


def document_for(r, letter_id):
    from ..models import IssuedLetter

    letter = IssuedLetter.objects.filter(
        pk=letter_id, module=C.MODULE, ref_type=C.REF_TYPE, ref_id=r.pk, revoked_at__isnull=True
    ).first()
    if letter is None or not letter.pdf:
        raise HrAutomationError("Document not found.", "not_found", 404)
    return letter


def request_withdrawal(r, data):
    services.withdrawal(r, {"action": "request", "reason": data.get("reason")}, None, via="portal")
    return r


# ─────────────────────────── a department's clearance ───────────────────────────


def task_json(task) -> dict:
    return {
        "id": task.pk,
        "deptKey": task.dept_key,
        "label": task.label,
        "instructions": task.instructions,
        "status": task.status,
        "statusLabel": C.CLEARANCE_LABEL.get(task.status, task.status),
        "remarks": task.remarks,
        "decidedBy": task.decided_by_name or None,
        "decidedAt": records.iso(task.decided_at),
        "file": {"name": task.file_name} if task.file else None,
    }


def clearance_state(task) -> dict:
    r = task.resignation
    tasks = [task]  # one link per task (the shape is a list, so a link may group a department's tasks later)
    return {
        "employee": {
            **_employee_block(r),
            "lastWorkingDate": records.iso(records.effective_lwd(r)),
            "refNo": r.ref_no,
            "separated": bool(r.separated_at),
        },
        "department": {"key": task.dept_key, "label": task.label, "contact": task.assignee_name or None},
        "tasks": [task_json(t) for t in tasks],
        "statuses": [{"key": k, "label": C.CLEARANCE_LABEL[k]} for k in C.CLEARANCE_STATUSES],
        "canDecide": not r.completed_at,
    }


def decide_clearance(task, data, upload):
    task_id = data.get("taskId") or task.pk
    if str(task_id) != str(task.pk):
        raise HrAutomationError("This link is for another clearance.", "not_found", 404)
    by = str(data.get("name") or "").strip()[:120] or task.assignee_name or task.assignee_email or task.label
    services.decide_task(task.resignation, task.pk, data, upload, by=by, via="portal")
    task.refresh_from_db()
    return task


# ─────────────────────────── an external settlement reviewer ───────────────────────────


def _step_emails(step) -> list[str]:
    return [a.strip().lower() for a in str((step or {}).get("email") or "").replace(";", ",").split(",") if a.strip()]


def review_state(s, link) -> dict:
    """The settlement as the external reviewer sees it (they review the figures, so the amounts are shown)."""
    r = s.resignation
    step = settle.next_step(s)
    return {
        "employee": {**_employee_block(r), "lastWorkingDate": records.iso(records.effective_lwd(r)), "refNo": r.ref_no},
        "settlement": settle.settlement_json(r, show=True),
        "step": {"key": step["key"], "label": step["label"]} if step else None,
        "canDecide": step is not None and link.email.lower() in _step_emails(step),
    }


def review_decide(s, link, data):
    step = settle.next_step(s)
    if step is None:
        raise HrAutomationError("This settlement is not waiting for a review.", "not_waiting", 409)
    if link.email.lower() not in _step_emails(step):
        raise HrAutomationError("This link is for another review step.", "not_your_step", 403)
    decision = str(data.get("decision") or "").strip().lower()
    if decision not in ("approve", "reject"):
        raise HrAutomationError("decision must be approve or reject.", "decision", field="decision")
    by = f"{step['label']} ({link.email})"
    settle.advance(
        s.resignation, {"decision": decision, "comment": data.get("comment")}, by=by, may_approve=False, via="portal"
    )
    s.refresh_from_db()
    from . import services as svc

    svc.after_settlement_step(s.resignation, s, request=None, by=by)
    return s
