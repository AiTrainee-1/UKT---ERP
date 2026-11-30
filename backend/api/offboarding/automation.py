"""The emails of Staff Offboarding, all through the HR Automation queue (hr_automation/queue.py), and the {{variables}}
of a resignation.

Each event plans its jobs (unique event keys, so nothing is ever sent twice); the queue's handler for module "offboarding"
(handle) is asked just before each one goes: it skips an email whose step is already done (a handover reminder after the
handover, a clearance reminder once the department decided, anything once the resignation was withdrawn ...), moves the
stage on when time has passed (the last working day reached) and fills the values fresh (the current last working day,
the current portal link). No email ever carries a salary figure (variables.without_salary on every stored and sent
value).

    plan_submission       acknowledgement (letters on submit attached) + review request now, the approval reminder
    plan_approval_reminder  the current step's reminder at + approval_reminder_hours (planned again at each step)
    plan_md_review        management review request + reminder (Settings' require_md_approval)
    plan_acceptance       acceptance email (letters attached, exit portal link), the notice-period plan, the settlement
                          reminder
    plan_notice           days before the last working day (Settings' reminder offsets, India 09:00): handover reminder,
                          each department's clearance request (+ pending reminder), exit interview link, final day,
                          exit checklist on the day; a reminder whose date has passed is not planned (a request is sent
                          now); re-planned (new event keys) whenever the last working day changes
    on_lwd_changed        the updated release confirmation now + plan_notice again
    on_separated / on_documents / on_paid / on_completed / cancel_all

Recipients: the employee (verified personal email, else the employee record's), the HOD (hod_scope), the department of a
clearance task, HR (Settings -> Automation's "HR notification emails", else Settings -> HR Contact), Accounts / IT (the
clearance departments' emails). No address: nothing planned (activity line email_not_planned).
"""

from __future__ import annotations

import logging
from datetime import datetime, time, timedelta

from django.utils import timezone

from .. import approval_workflow as approval
from ..clock import FACTORY_TZ, ist_today
from ..hr_automation import activity, portal, queue, variables
from ..hr_automation.mail import parse_addresses
from . import constants as C
from . import records

logger = logging.getLogger(__name__)

EMPLOYEE_TYPES = (
    "offboarding_acknowledgement",
    "offboarding_accepted",
    "offboarding_lwd_changed",
    "offboarding_handover_reminder",
    "offboarding_exit_interview",
    "offboarding_final_day",
    "offboarding_relieved",
    "offboarding_payment_confirmation",
    "offboarding_documents_ready",
    "offboarding_farewell",
)
# emails that only matter while the employee is still serving notice
BEFORE_SEPARATION = (
    "offboarding_review_request",
    "offboarding_approval_reminder",
    "offboarding_handover_reminder",
    "offboarding_exit_interview",
    "offboarding_final_day",
    "offboarding_exit_checklist",
)


def now():
    return timezone.now()


def at_nine(d) -> datetime:
    return datetime.combine(d, time(9, 0), tzinfo=FACTORY_TZ)


def fmt(d) -> str:
    from ..document_pdf import fmt_date

    return fmt_date(d, "")


def _bullets(lines) -> str:
    return "\n".join(f"• {line}" for line in lines if line)


# ─────────────────────────── recipients ───────────────────────────


def hr_recipients() -> list[str]:
    from ..models import HrAutomationSettings, PayrollSettings

    good = [a for a in parse_addresses(HrAutomationSettings.get().hr_notify_emails) if records.valid_email(a)]
    if good:
        return good
    address = PayrollSettings.get().hr_contact_email
    return [str(address).strip()] if records.valid_email(address) else []


def department_emails(*keys) -> list[str]:
    """The clearance departments' own addresses (Settings) for the keys asked (accounts, it ...)."""
    out = []
    for row in records.settings_row().clearance_departments or []:
        if row.get("key") in keys:
            out.extend(a for a in parse_addresses(row.get("email") or "") if records.valid_email(a))
    return out


def _unique(addresses) -> list[str]:
    seen, out = set(), []
    for a in addresses:
        if a and a.lower() not in seen:
            seen.add(a.lower())
            out.append(a)
    return out


# ─────────────────────────── the portal links ───────────────────────────


def _crypto():
    from ..onboarding import crypto  # the engine's Fernet helper (salted key; the address is not personal data)

    return crypto


def portal_url(r) -> str:
    return _crypto().decrypt(r.portal_link_enc) or ""


def origin_from(url: str, purpose: str) -> str:
    route = portal.ROUTES[purpose]
    return url.split(route + "/", 1)[0] if route + "/" in (url or "") else ""


def known_origin(r) -> str:
    """Where the frontend is served, as seen when the first link was issued (the queue has no request)."""
    from django.conf import settings as dj_settings

    if getattr(dj_settings, "FRONTEND_URL", ""):
        return dj_settings.FRONTEND_URL.rstrip("/")
    url = portal_url(r)
    if url:
        return origin_from(url, C.PORTAL_PURPOSE)
    for task in r.clearance_tasks.exclude(link_enc=""):
        found = origin_from(_crypto().decrypt(task.link_enc) or "", C.CLEARANCE_PURPOSE)
        if found:
            return found
    return ""


def _active_link(purpose, ref_type, ref_id):
    from ..models import PortalLink

    return (
        PortalLink.objects.filter(
            purpose=purpose, ref_type=ref_type, ref_id=ref_id, revoked_at__isnull=True, expires_at__gt=now()
        )
        .order_by("-created_at", "-id")
        .first()
    )


def exit_link_days(r) -> int:
    """Long enough to outlast the last working day and Settings' exit portal validity after it."""
    s = records.settings_row()
    days = max(7, int(s.exit_portal_days or 90))
    end = records.effective_lwd(r)
    if end:
        days = max(days, (end - ist_today()).days + int(s.exit_portal_days or 90))
    return max(1, min(730, days))


def issue_exit_link(r, *, by: str, origin: str, email: str | None = None):
    """A fresh exit portal link (older ones and their sessions revoked), its address kept encrypted on the resignation.
    None when the employee has no email."""
    from ..models import ResignationRequest

    address = email or records.employee_email(r)
    if not address:
        return None
    days = exit_link_days(r)
    link, token = portal.issue_link(C.PORTAL_PURPOSE, C.REF_TYPE, r.pk, address, created_by=by, days=days, max_days=730)
    url = f"{origin or known_origin(r)}{portal.ROUTES[C.PORTAL_PURPOSE]}/{token}"
    r.portal_link_enc = _crypto().encrypt(url)
    ResignationRequest.objects.filter(pk=r.pk).update(portal_link_enc=r.portal_link_enc)
    return link


def ensure_exit_link(r, *, min_days: int = 2, origin: str = "") -> str:
    """The employee's working exit portal address: extended to Settings' validity when it is still open, a new one when
    there is none (or it ends within `min_days`)."""
    from ..models import PortalLink

    link = _active_link(C.PORTAL_PURPOSE, C.REF_TYPE, r.pk)
    if link is not None and r.portal_link_enc:
        wanted = now() + timedelta(days=exit_link_days(r))
        if link.expires_at < wanted:
            PortalLink.objects.filter(pk=link.pk).update(expires_at=wanted)
        if link.expires_at > now() + timedelta(days=min_days) or link.expires_at < wanted:
            return portal_url(r)
    issue_exit_link(r, by="", origin=origin or known_origin(r))
    return portal_url(r)


def task_url(task) -> str:
    return _crypto().decrypt(task.link_enc) or ""


def issue_task_link(task, *, by: str, origin: str):
    """A department's own clearance link for one task (older ones revoked). None without the department's email."""
    from ..models import ExitClearanceTask

    if not records.valid_email(task.assignee_email):
        return None
    end = records.effective_lwd(task.resignation)
    days = 37 if end is None else max(7, (end - ist_today()).days + 30)  # the last working day + a month
    link, token = portal.issue_link(
        C.CLEARANCE_PURPOSE,
        C.CLEARANCE_REF_TYPE,
        task.pk,
        task.assignee_email.strip(),
        created_by=by,
        days=min(180, days),
        max_days=180,
    )
    url = f"{origin or known_origin(task.resignation)}{portal.ROUTES[C.CLEARANCE_PURPOSE]}/{token}"
    task.link_enc = _crypto().encrypt(url)
    ExitClearanceTask.objects.filter(pk=task.pk).update(link_enc=task.link_enc)
    return link


def ensure_task_link(task) -> str:
    link = _active_link(C.CLEARANCE_PURPOSE, C.CLEARANCE_REF_TYPE, task.pk)
    if link is not None and task.link_enc and link.expires_at > now() + timedelta(days=2):
        return task_url(task)
    issue_task_link(task, by="", origin=known_origin(task.resignation))
    return task_url(task)


# ─────────────────────────── the values ({{variables}}) ───────────────────────────


def hr_contact_text() -> str:
    from ..models import PayrollSettings

    ps = PayrollSettings.get()
    parts = (ps.hr_contact_name or "", ps.hr_contact_phone or "", ps.hr_contact_email or "")
    return ", ".join(v.strip() for v in parts if (v or "").strip())


def _service_period(emp, end) -> str:
    from ..hr_automation.variables import employee_values

    joined = employee_values(emp).get("joining_date") if emp is not None else ""
    return f"{joined} to {fmt(end)}" if joined and end else ""


def checklist(r) -> list[str]:
    handover = records.one(r, "handover")
    summary = records.clearance_summary(records.clearance_tasks(r))
    s = records.settlement_of(r)
    interview = records.one(r, "exit_interview")
    lines = [
        "Handover: " + ("recorded" if handover is not None and handover.submitted_at else "pending"),
        f"Clearance: {summary['decided']} of {summary['total']} departments answered"
        + (f" ({summary['pending']} pending)" if summary["pending"] else ""),
        "Settlement: " + (C.SETTLEMENT_LABEL.get(s.status, s.status) if s else "not prepared yet"),
    ]
    if records.settings_row().exit_interview_enabled:
        lines.append(
            "Exit interview: " + ("submitted" if interview is not None and interview.submitted_at else "not yet")
        )
    return lines


def resignation_values(r, *, with_links: bool = True) -> dict[str, str]:
    """Every {{variable}} of a resignation for the offboarding emails and letters (fnf_* included for letters; the email
    paths blank them: variables.without_salary)."""
    from ..hr_automation.variables import employee_values

    emp = r.employee if r.employee_id else None
    values = employee_values(emp) if emp is not None else {}
    end = records.effective_lwd(r)
    s = records.settlement_of(r)
    letters = records.active_letters(r)
    pending = [t.label for t in records.clearance_tasks(r) if t.status == "pending"]
    origin = known_origin(r) if with_links else ""
    values.update(
        {
            "resignation_ref": r.ref_no or "",
            "resignation_date": fmt(records.submitted_on(r)),
            "last_working_date": fmt(end),
            "relieving_date": fmt(r.separation_effective_date or end),
            "resignation_reason": r.reason or "",
            "resignation_status": r.status or "",
            "resignation_stage": C.STAGE_LABEL.get(r.offboarding_stage, r.offboarding_stage or ""),
            "notice_period": f"{r.notice_days} {'working ' if r.notice_basis == 'working' else ''}days"
            if r.notice_days is not None
            else "",
            "service_period": _service_period(emp, end),
            "hr_contact": hr_contact_text(),
            "pending_departments": _bullets(pending),
            "documents_list": _bullets(f"{x.title} ({x.ref_no})" for x in letters),
            "checklist_items": _bullets(checklist(r)),
            "settlement_status": C.SETTLEMENT_LABEL.get(s.status, s.status) if s else "Not prepared yet",
            "settlement_due_date": fmt(s.wages_due_date) if s and s.wages_due_date else fmt(wages_due(r)),
            "payment_date": fmt(s.paid_at) if s and s.paid_at else "",
            "payment_mode": (s.payment_mode or "").replace("_", " ").capitalize() if s else "",
            "payment_ref": (s.payment_ref or "") if s else "",
            "fnf_earnings": _rupee(s.total_earnings) if s else "",
            "fnf_deductions": _rupee(s.total_deductions) if s else "",
            "fnf_net": _rupee(s.net_amount) if s else "",
            "fnf_payment_date": fmt(s.paid_at or s.wages_due_date) if s else "",
            "resignation_link": f"{origin}/hr/resignation/requests/{r.pk}"
            if origin
            else f"/hr/resignation/requests/{r.pk}",
        }
    )
    if with_links:
        values["exit_portal_link"] = portal_url(r)
    return values


def _rupee(amount) -> str:
    from ..document_pdf import rupee

    return rupee(amount) if amount not in (None, "") else ""


def wages_due(r):
    end = records.effective_lwd(r)
    if not end:
        return None
    s = records.settings_row()
    return records.add_working_days(
        end, int(s.wages_due_working_days or 0), r.employee.branch_id if r.employee_id else None
    )


def provider(ref_id) -> dict[str, str]:
    from ..models import ResignationRequest

    r = (
        ResignationRequest.objects.select_related(
            "employee__department", "employee__designation", "employee__branch", "employee__reporting_manager"
        )
        .filter(pk=ref_id)
        .first()
    )
    return resignation_values(r) if r else {}


CATALOG = [
    *variables.EMPLOYEE_CATALOG,
    *variables.OFFBOARDING_CATALOG,
    ("resignation_ref", "Resignation reference", "RES-2026-0012"),
    ("resignation_stage", "Offboarding stage", "Serving notice"),
    ("exit_portal_link", "Exit portal link", "https://hrms.example/offboarding/…"),
    ("hr_contact", "HR contact (name, phone, email)", "HR Department, 98765 43210"),
    ("pending_departments", "Departments whose clearance is pending (list)", "• IT / EDP\n• Stores"),
    ("documents_list", "Issued documents (list)", "• Relieving letter (UKT/HR/REL/2026/0012)"),
    ("checklist_items", "Exit checklist (list)", "• Handover: recorded\n• Clearance: 6 of 7 departments answered"),
    ("settlement_status", "Settlement status", "Prepared by HR"),
    ("settlement_due_date", "Wages due date", "30 December 2026"),
    ("payment_date", "Settlement payment date", "30 December 2026"),
    ("payment_mode", "Settlement payment mode", "Bank transfer"),
    ("payment_ref", "Settlement payment reference", "UTR 123456789"),
    ("resignation_link", "The resignation's HRMS page (for HR)", "https://hrms.example/hr/resignation/requests/12"),
]


# ─────────────────────────── planning ───────────────────────────


def _key(r, suffix: str) -> str:
    return f"offboarding:{r.pk}:{suffix}"


def _bump(r) -> int:
    from ..models import ResignationRequest

    r.automation_seq = (r.automation_seq or 0) + 1
    ResignationRequest.objects.filter(pk=r.pk).update(automation_seq=r.automation_seq)
    return r.automation_seq


def _note_unplanned(r, email_type: str, why: str) -> None:
    activity.log(C.MODULE, C.REF_TYPE, r.pk, "email_not_planned", f"Not planned: {email_type}", detail=why)


def schedule(
    r,
    stage,
    suffix,
    email_type,
    to,
    *,
    due=None,
    cc=(),
    params=None,
    attachments=None,
    recipient="",
    created_by="system",
):
    """One queue job for the resignation. Without an address nothing is planned (an activity line says so). Stored values
    never hold a salary figure."""
    to = _unique(a for a in to or [] if records.valid_email(a))
    if not to:
        _note_unplanned(r, email_type, "No email address to send it to.")
        return None
    stored = variables.without_salary(resignation_values(r, with_links=False))
    stored.update(params or {})
    stored["resignationId"] = r.pk
    try:
        return queue.schedule(
            C.MODULE,
            C.REF_TYPE,
            r.pk,
            stage,
            _key(r, suffix),
            email_type,
            to,
            cc=[a for a in _unique(cc) if a.lower() not in {x.lower() for x in to}],
            due_at=max(due, now()) if due else now(),
            params=stored,
            attachments=attachments,
            recipient_name=recipient or records.person_name(r.employee),
            created_by=created_by or "system",
        )
    except Exception:  # a bad stored address never breaks the HR step that planned the email
        logger.exception("Could not plan %s for resignation %s", email_type, r.pk)
        return None


def _enabled() -> bool:
    return bool(records.settings_row().enabled)


def plan_submission(r, letter_ids=(), *, by: str = "") -> None:
    if not _enabled():
        return
    ids = sorted(int(i) for i in letter_ids or [])
    schedule(
        r,
        "submission",
        "acknowledgement",
        "offboarding_acknowledgement",
        [records.employee_email(r)],
        attachments={"letterIds": ids} if ids else None,
        created_by=by,
    )
    plan_review_request(r, by=by)


def _approvers(r) -> tuple[list[str], list[str], str, str]:
    """(to, cc, name, waiting key) of the current approval step."""
    if r.offboarding_stage == "md_review" or r.md_status == "pending":
        return hr_recipients(), [], "Management / HR", "md"
    progress = approval.progress(C.WORKFLOW, r)
    waiting = progress.get("waitingFor") or []
    trail = len(approval.trail_of(C.WORKFLOW, r))
    key = f"{trail}:{'-'.join(waiting) or 'none'}"
    if approval.HOD in waiting:
        hod = records.employee_hod(r.employee)
        address = records.hod_email(r.employee)
        if address:
            return [address], hr_recipients(), records.person_name(hod.employee) if hod else "Department Head", key
    return hr_recipients(), [], "HR Team", key


def plan_review_request(r, *, by: str = "") -> None:
    if not _enabled():
        return
    to, cc, name, key = _approvers(r)
    schedule(
        r,
        "approval",
        f"review:{key}",
        "offboarding_review_request",
        to,
        cc=cc,
        params={"approver": name, "waitingKey": key},
        recipient=name,
        created_by=by,
    )
    plan_approval_reminder(r)


def plan_approval_reminder(r) -> None:
    queue.cancel(C.MODULE, C.REF_TYPE, r.pk, "approval_reminder", "Planned again")
    s = records.settings_row()
    if not s.enabled:
        return
    to, cc, name, key = _approvers(r)
    waiting = "management's decision" if key == "md" else ("the Department Head" if "hod" in key else "HR")
    schedule(
        r,
        "approval_reminder",
        f"approval_reminder:{key}",
        "offboarding_approval_reminder",
        to,
        cc=cc,
        due=now() + timedelta(hours=max(1, int(s.approval_reminder_hours or 24))),
        params={"approver": name, "waitingKey": key, "waiting_for": waiting},
        recipient=name,
    )


def plan_acceptance(r, letter_ids=(), *, by: str = "") -> None:
    queue.cancel(C.MODULE, C.REF_TYPE, r.pk, "approval_reminder", "Accepted")
    if not _enabled():
        return
    ids = sorted(int(i) for i in letter_ids or [])
    schedule(
        r,
        "acceptance",
        f"accepted:{len(r.stage_history or [])}",
        "offboarding_accepted",
        [records.employee_email(r)],
        attachments={"letterIds": ids} if ids else None,
        created_by=by,
    )
    plan_notice(r)
    plan_settlement_reminder(r)


def plan_notice(r) -> None:
    """The notice-period emails, dated from the last working day in force (the waiting ones of an earlier plan are
    cancelled first). A reminder whose date has passed is not planned; a clearance request or the exit interview link is
    sent now instead (short notice)."""
    for stage in ("notice", "clearance"):
        queue.cancel(C.MODULE, C.REF_TYPE, r.pk, stage, "Planned again")
    s = records.settings_row()
    end = records.effective_lwd(r)
    if not s.enabled or not end or r.separated_at or r.withdrawn_at:
        return
    today = ist_today()
    if end < today:
        return
    seq = _bump(r)
    offsets = {**C.DEFAULT_REMINDER_OFFSETS, **(s.reminder_offsets or {})}

    def due(key):
        return at_nine(end - timedelta(days=max(0, int(offsets.get(key) or 0))))

    t = now()
    employee = [records.employee_email(r)]
    hod = records.hod_email(r.employee)
    if due("handover") > t:
        schedule(
            r,
            "notice",
            f"notice:{seq}:handover",
            "offboarding_handover_reminder",
            employee,
            cc=[hod] if hod else [],
            due=due("handover"),
        )
    if s.exit_interview_enabled:
        schedule(
            r,
            "notice",
            f"notice:{seq}:exit_interview",
            "offboarding_exit_interview",
            employee,
            due=max(due("exitInterview"), t),
        )
    if due("finalDay") > t:
        schedule(
            r,
            "notice",
            f"notice:{seq}:final_day",
            "offboarding_final_day",
            employee,
            cc=hr_recipients(),
            due=due("finalDay"),
        )
    if s.separation_reminder:
        schedule(
            r,
            "notice",
            f"notice:{seq}:exit_checklist",
            "offboarding_exit_checklist",
            _unique(hr_recipients() + department_emails("accounts", "it")),
            due=max(at_nine(end), t),
            recipient="HR Team",
        )
    for task in records.clearance_tasks(r):
        if task.status == "pending":
            plan_task(r, task, seq=seq, offsets=offsets)


def plan_task(r, task, *, seq=None, offsets=None, now_too: bool = False) -> None:
    """A department's clearance request (LWD - clearance offset, or now when that has passed / `now_too`) and its
    pending reminder (LWD - pendingClearance offset; not planned when passed)."""
    s = records.settings_row()
    end = records.effective_lwd(r)
    if not s.enabled or not end:
        return
    if not records.valid_email(task.assignee_email):
        _note_unplanned(r, "offboarding_clearance_request", f"{task.label}: no email address for the department.")
        return
    seq = seq if seq is not None else r.automation_seq or _bump(r)
    offsets = offsets or {**C.DEFAULT_REMINDER_OFFSETS, **(s.reminder_offsets or {})}
    t = now()
    request_due = t if now_too else max(at_nine(end - timedelta(days=int(offsets.get("clearance") or 0))), t)
    params = {"taskId": task.pk}
    contact = task.assignee_name or task.label
    suffix = f"clearance:{seq}:{task.pk}" + (f":now{int(t.timestamp())}" if now_too else "")
    schedule(
        r,
        "clearance",
        suffix,
        "offboarding_clearance_request",
        [task.assignee_email],
        due=request_due,
        params=params,
        recipient=contact,
    )
    reminder_due = at_nine(end - timedelta(days=int(offsets.get("pendingClearance") or 0)))
    if reminder_due > max(t, request_due):
        schedule(
            r,
            "clearance",
            f"clearance:{seq}:{task.pk}:reminder",
            "offboarding_clearance_reminder",
            [task.assignee_email],
            due=reminder_due,
            params=params,
            recipient=contact,
        )


def plan_settlement_reminder(r) -> None:
    queue.cancel(C.MODULE, C.REF_TYPE, r.pk, "settlement", "Planned again")
    s = records.settings_row()
    end = records.effective_lwd(r)
    if not s.enabled or not end:
        return
    seq = r.automation_seq or 0
    schedule(
        r,
        "settlement",
        f"settlement:{seq}:reminder",
        "offboarding_settlement_reminder",
        _unique(department_emails("accounts") + hr_recipients()),
        due=at_nine(end + timedelta(days=1)),
        recipient="Accounts / HR",
    )


def on_lwd_changed(r, previous, reason: str, letter_ids=(), *, by: str = "") -> None:
    if _enabled():
        ids = sorted(int(i) for i in letter_ids or [])
        hod = records.hod_email(r.employee)
        schedule(
            r,
            "lwd",
            f"lwd_changed:{len(r.lwd_history or [])}",
            "offboarding_lwd_changed",
            [records.employee_email(r)],
            cc=hr_recipients() + ([hod] if hod else []),
            params={"previous_last_working_date": fmt(previous), "lwd_change_reason": reason},
            attachments={"letterIds": ids} if ids else None,
            created_by=by,
        )
    if r.accepted_at and not r.separated_at:
        plan_notice(r)
        plan_settlement_reminder(r)


def on_separated(r, letter_ids=(), *, by: str = "") -> None:
    for stage in ("approval", "approval_reminder", "notice"):
        queue.cancel(C.MODULE, C.REF_TYPE, r.pk, stage, "Separated")
    if not _enabled():
        return
    ids = sorted(int(i) for i in letter_ids or [])
    schedule(
        r,
        "separation",
        "relieved",
        "offboarding_relieved",
        [records.employee_email(r)],
        attachments={"letterIds": ids} if ids else None,
        created_by=by,
    )


def on_documents(r, letter_ids, *, by: str = "") -> None:
    if not _enabled() or not letter_ids:
        return
    ids = sorted(int(i) for i in letter_ids)
    schedule(
        r,
        "documents",
        f"documents:{ids[0]}-{ids[-1]}",
        "offboarding_documents_ready",
        [records.employee_email(r)],
        attachments={"letterIds": ids},
        params={"letterIds": ids},
        created_by=by,
    )


def on_paid(r, *, by: str = "") -> None:
    queue.cancel(C.MODULE, C.REF_TYPE, r.pk, "settlement", "Settlement paid")
    if _enabled():
        schedule(
            r,
            "payment",
            "payment_confirmation",
            "offboarding_payment_confirmation",
            [records.employee_email(r)],
            created_by=by,
        )


def on_completed(r, letter_ids=(), *, by: str = "") -> None:
    queue.cancel(C.MODULE, C.REF_TYPE, r.pk, None, "Offboarding completed")
    if not _enabled():
        return
    ids = sorted(int(i) for i in letter_ids or [])
    schedule(
        r,
        "completion",
        "farewell",
        "offboarding_farewell",
        [records.employee_email(r)],
        attachments={"letterIds": ids} if ids else None,
        created_by=by,
    )


def plan_settlement_review(r, settlement, step: dict, *, by: str = "") -> None:
    """The external reviewer's email (the link itself is filled when it goes, from the settlement's encrypted copy)."""
    if not _enabled():
        return
    n = len(settlement.history or [])
    schedule(
        r,
        "settlement_review",
        f"settlement_review:{settlement.pk}:{n}",
        "offboarding_settlement_review",
        parse_addresses(step.get("email") or ""),
        params={"review_step": step.get("label") or step.get("key"), "settlementStep": step.get("key")},
        recipient=step.get("label") or "",
        created_by=by,
    )


def cancel_all(r, reason: str) -> int:
    return queue.cancel(C.MODULE, C.REF_TYPE, r.pk, None, reason)


# ─────────────────────────── the queue handler ───────────────────────────


def _skip(reason: str):
    return queue.Decision(send=False, reason=reason)


def _task_of(r, job):
    from ..models import ExitClearanceTask

    task_id = (job.params or {}).get("taskId")
    return ExitClearanceTask.objects.filter(pk=task_id, resignation=r).first() if task_id else None


def _stage_done(r, job) -> str | None:
    """Why this email is no longer needed (None = send it)."""
    t = job.email_type
    params = job.params or {}
    if r.withdrawn_at:
        return "The resignation was withdrawn."
    if r.status == "rejected" or r.md_status == "rejected":
        return "The resignation was rejected."
    if r.separated_at and t in BEFORE_SEPARATION:
        return "The employee is already separated."
    if t in ("offboarding_review_request", "offboarding_approval_reminder"):
        if r.accepted_at:
            return "The resignation is already accepted."
        current = _approvers(r)[3]
        if params.get("waitingKey") and params["waitingKey"] != current:
            return "The resignation has moved to another approval step."
    if t == "offboarding_accepted" and not r.accepted_at:
        return "The resignation is not accepted."
    if t == "offboarding_handover_reminder":
        handover = records.one(r, "handover")
        if handover is not None and handover.submitted_at:
            return "The handover is already recorded."
    if t in ("offboarding_clearance_request", "offboarding_clearance_reminder"):
        task = _task_of(r, job)
        if task is None:
            return "The clearance task no longer exists."
        if task.status != "pending":
            return f"{task.label} already answered ({C.CLEARANCE_LABEL.get(task.status, task.status)})."
    if t == "offboarding_exit_interview":
        interview = records.one(r, "exit_interview")
        if interview is not None and interview.submitted_at:
            return "The exit interview was already submitted."
        if not records.settings_row().exit_interview_enabled:
            return "The exit interview is switched off."
    if t in ("offboarding_settlement_reminder",) and records.settlement_paid(r):
        return "The settlement is already paid."
    if t == "offboarding_payment_confirmation" and not records.settlement_paid(r):
        return "The settlement is not marked paid."
    if t == "offboarding_settlement_review":
        s = records.settlement_of(r)
        step = params.get("settlementStep")
        if s is None or step not in C.STEP_STATUS or _next_step_key(s) != step:
            return "The settlement is no longer waiting for this review."
    return None


def _next_step_key(s) -> str | None:
    from .settlement import next_step

    step = next_step(s)
    return step.get("key") if step else None


def handle(job):
    """The queue's question for every due offboarding email: send it (with fresh values, never a salary figure) or skip
    it."""
    from ..models import ResignationRequest

    if job.ref_type != C.REF_TYPE:
        return None  # not a resignation's email: sent as stored
    r = (
        ResignationRequest.objects.select_related(
            "employee__department", "employee__designation", "employee__branch", "employee__reporting_manager"
        )
        .filter(pk=job.ref_id)
        .first()
    )
    if r is None:
        return _skip("The resignation no longer exists.")
    try:
        records.refresh_stage(r)  # the last working day may have been reached since the last step
    except Exception:
        logger.exception("Could not refresh the stage of resignation %s", r.pk)
    reason = _stage_done(r, job)
    if reason:
        return _skip(reason)
    t = job.email_type
    params = job.params or {}
    if t in EMPLOYEE_TYPES and r.accepted_at:
        try:
            ensure_exit_link(r)
        except Exception:
            logger.exception("Could not renew the exit portal link of resignation %s", r.pk)
    values = resignation_values(r)
    for key in ("approver", "waiting_for", "previous_last_working_date", "lwd_change_reason", "review_step"):
        if params.get(key):
            values[key] = params[key]
    if t == "offboarding_settlement_review":
        s = records.settlement_of(r)
        values["review_link"] = (_crypto().decrypt(s.review_link_enc) or "") if s is not None else ""
    to = None
    if t in EMPLOYEE_TYPES:
        to = [records.employee_email(r)]
    if t in ("offboarding_clearance_request", "offboarding_clearance_reminder"):
        task = _task_of(r, job)
        url = ""
        try:
            url = ensure_task_link(task)
        except Exception:
            logger.exception("Could not issue the clearance link of task %s", task.pk)
        values.update(
            {
                "clearance_link": url,
                "clearance_department": task.label,
                "clearance_contact": task.assignee_name or task.label,
                "clearance_instructions": task.instructions or "",
            }
        )
        to = [task.assignee_email]
    if params.get("letterIds"):
        from ..models import IssuedLetter

        sent = IssuedLetter.objects.filter(
            pk__in=params["letterIds"], revoked_at__isnull=True, superseded_by__isnull=True
        ).order_by("id")
        values["documents_list"] = _bullets(f"{x.title} ({x.ref_no})" for x in sent)
    elif job.attachments and (job.attachments or {}).get("letterIds"):
        from ..models import IssuedLetter

        sent = IssuedLetter.objects.filter(pk__in=job.attachments["letterIds"], revoked_at__isnull=True).order_by("id")
        values["documents_list"] = _bullets(f"{x.title} ({x.ref_no})" for x in sent)
    to = [a for a in to or [] if records.valid_email(a)] or None
    return queue.Decision(params=variables.without_salary(values), to=to or [], employee_id=r.employee_id)


def after_send(job, log) -> None:
    """A sent clearance request stamps its task (requested_at); a sent reminder is counted."""
    from django.db.models import F

    from ..models import ExitClearanceTask, ResignationRequest

    if job.ref_type != C.REF_TYPE:
        return
    task_id = (job.params or {}).get("taskId")
    if job.email_type == "offboarding_clearance_request" and task_id:
        ExitClearanceTask.objects.filter(pk=task_id, requested_at__isnull=True).update(
            requested_at=log.created_at or now()
        )
        r = ResignationRequest.objects.filter(pk=job.ref_id).first()
        if r is not None:
            records.refresh_stage(r)
    elif job.email_type == "offboarding_clearance_reminder" and task_id:
        ExitClearanceTask.objects.filter(pk=task_id).update(reminder_count=F("reminder_count") + 1)


# ─────────────────────────── registration with the engine ───────────────────────────


def register() -> None:
    """Hook Staff Offboarding into the engine (idempotent; done at import and from apps.ready)."""
    queue.register_handler(C.MODULE, handle)
    queue.register_after_send(C.MODULE, after_send)
    variables.register(C.MODULE, C.REF_TYPE, provider)
    variables.register_catalog(C.MODULE, CATALOG, ref_type=C.REF_TYPE)


register()
