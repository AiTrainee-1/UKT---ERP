"""HR's steps of Staff Offboarding, and the hooks the existing resignation flow calls. Every refusal is an
HrAutomationError (views answer {error, code, ...} with its status).

Hooks (recruitment_views.py; never break the call that runs them: safe()):
    on_submitted          a new resignation (mobile app, Employee Web App, HR offline): ref no, notice + last working day,
                          acknowledgement letter + email, review request, approval reminder
    on_advanced           the HOD / HR pipeline passed it on: the next approver's review request
    on_workflow_approved  the final HOD / HR approval: management review (Settings' require_md_approval) or accepted.
                          It NEVER deactivates the employee any more (owner 2026-11-28): only Confirm Employee Separation
    on_rejected           cancels the plan and closes the links

HR's steps:
    register_offline      HR records a resignation received on paper, with evidence
    md_decision / accept  management's decision; acceptance: confirmed last working day, letters, clearance tasks, exit
                          portal link, the notice-period plan
    change_lwd / early_release / notice_waiver / withdrawal
    record_handover / clearance_action / decide_task / resend_task
    issue_letters / record_check / separate / complete / update_task / send_portal_link / update_settings
"""

from __future__ import annotations

import logging
import os

from django.core.files.base import ContentFile
from django.db import transaction
from django.utils import timezone

from .. import approval_workflow as approval
from ..audit_utils import log_action
from ..auth import get_hr_display_name
from ..branch_scope import get_branch_scope
from ..clock import ist_today
from ..hr_automation import activity, letters, portal, variables
from ..hr_automation.errors import HrAutomationError
from ..hr_automation.refs import next_ref
from . import automation, records
from . import constants as C

logger = logging.getLogger(__name__)

TEXT_MAX = 200
NOTE_MAX = 2000
EVIDENCE_TYPES = {".pdf": "application/pdf", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png"}
EVIDENCE_MAX = 10 * 1024 * 1024


def now():
    return timezone.now()


def hr_name(request) -> str:
    return get_hr_display_name(request) if request is not None else "System"


def origin(request) -> str:
    from ..settlement_automation.service import public_origin

    return public_origin(request) if request is not None else ""


def salary_visible(request) -> bool:
    return variables.salary_visible(request)


def safe(fn, *args, **kwargs):
    """Run an offboarding hook from the existing resignation flow: a failure is logged (and noted on the timeline), never
    passed to the mobile app / HOD / HR call that triggered it."""
    try:
        with transaction.atomic():
            return fn(*args, **kwargs)
    except Exception:
        logger.exception("Offboarding step %s failed", getattr(fn, "__name__", fn))
        r = args[0] if args else None
        if r is not None and getattr(r, "pk", None):
            activity.log(
                C.MODULE,
                C.REF_TYPE,
                r.pk,
                "automation_failed",
                "An automatic offboarding step failed (see the server log)",
                detail=getattr(fn, "__name__", ""),
            )
        return None


def _text(data, key, *, required=False, label=None, limit=TEXT_MAX) -> str:
    value = str(data.get(key) or "").replace("\r\n", "\n").strip()
    if required and not value:
        raise HrAutomationError(f"{label or key} is required.", key, field=key)
    if len(value) > limit:
        raise HrAutomationError(f"{label or key} must be at most {limit} characters.", key, field=key)
    return value


def _date(data, key, *, label=None, required=False):
    try:
        value = records.parse_date(data.get(key))
    except ValueError:
        raise HrAutomationError(f"{label or key} must be a date like 2026-12-28.", key, field=key)
    if required and value is None:
        raise HrAutomationError(f"{label or key} is required.", key, field=key)
    return value


def _flag(value, key) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, int) and value in (0, 1):
        return bool(value)
    if isinstance(value, str) and value.strip().lower() in ("true", "false", "1", "0", "yes", "no", "on", "off"):
        return value.strip().lower() in ("true", "1", "yes", "on")
    raise HrAutomationError(f"{key} must be true or false.", key, field=key)


def _int(data, key, lo, hi, *, label=None):
    raw = data.get(key)
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        value = lo - 1
    if not lo <= value <= hi:
        raise HrAutomationError(f"{label or key} must be between {lo} and {hi}.", key, field=key)
    return value


def _save(r, *fields) -> None:
    from ..models import ResignationRequest

    values = {f: getattr(r, f) for f in fields}
    values["updated_at"] = now()
    ResignationRequest.objects.filter(pk=r.pk).update(**values)


def _open(r) -> None:
    if r.offboarding_stage in C.CLOSED or r.withdrawn_at:
        raise HrAutomationError("This resignation is closed.", "closed", 409)


def _not_separated(r) -> None:
    if r.separated_at:
        raise HrAutomationError("The employee is already separated.", "already_separated", 409)


def _right(request, kind: str) -> None:
    from .. import hr_access

    if request is None:
        return
    actor = hr_access.request_actor(request)
    if actor is None or not hr_access.may_approve(actor, kind):
        text = hr_access.refusal_text(actor, kind) if actor is not None else "This account is disabled."
        raise HrAutomationError(text, "approval_not_permitted", 403, kind=kind)


def may(request, kind: str) -> bool:
    from .. import hr_access

    if request is None:
        return True
    actor = hr_access.request_actor(request)
    return bool(actor is not None and hr_access.may_approve(actor, kind))


# ─────────────────────────── the resignation's own fields ───────────────────────────


def ensure_fields(r) -> None:
    """Fill what an older row (or a row a server on the old code inserted) lacks: ref no, resignation date, the notice
    period and its last working day, the requested date. Idempotent."""
    fields = []
    if not r.ref_no:
        year = (records.ist_date(r.created_at) or ist_today()).year
        r.ref_no = f"RES-{year}-{next_ref(f'RES-{year}'):04d}"
        fields.append("ref_no")
    if not r.submitted_on:
        r.submitted_on = records.ist_date(r.created_at) or ist_today()
        fields.append("submitted_on")
    if r.requested_lwd is None and r.last_working_date and not r.computed_lwd:
        r.requested_lwd = r.last_working_date  # what the employee's app sent
        fields.append("requested_lwd")
    if r.notice_days is None and r.employee_id:
        days, basis = records.notice_policy(r.employee)
        r.notice_days, r.notice_basis = days, basis
        fields += ["notice_days", "notice_basis"]
    if r.computed_lwd is None and r.notice_days is not None:
        r.computed_lwd = records.compute_lwd(
            r.submitted_on, r.notice_days, r.notice_basis or "calendar", r.employee.branch_id if r.employee_id else None
        )
        fields.append("computed_lwd")
    if r.last_working_date is None and records.effective_lwd(r):
        r.last_working_date = records.effective_lwd(r)  # the apps and the reports show the last working day in force
        fields.append("last_working_date")
    if fields:
        _save(r, *fields)


def letter_values(r, request=None) -> dict:
    """The {{variables}} a letter is issued with: the F&F figures blank when the issuing account may not see salaries."""
    values = variables.context(C.MODULE, C.REF_TYPE, r.pk, employee=r.employee if r.employee_id else None)
    return values if request is None or salary_visible(request) else variables.without_salary(values)


def _issue(r, keys, *, by: str, request=None) -> list:
    """Issue the given offboarding templates for the resignation (the ones switched off or missing are skipped)."""
    letters.ensure_defaults()
    issued = []
    templates = records.letter_templates(keys)
    for key in [str(k) for k in keys or []]:
        tpl = templates.get(key)
        if tpl is None or not tpl.is_active:
            continue
        issued.append(
            letters.issue(
                tpl,
                module=C.MODULE,
                ref_type=C.REF_TYPE,
                ref_id=r.pk,
                values=letter_values(r, request),
                employee=r.employee,
                issued_by=by,
            )
        )
    return issued


# ─────────────────────────── hooks of the existing flow ───────────────────────────


def on_submitted(r, request=None, *, by: str = "") -> None:
    """A new resignation, from the apps or HR: the offboarding fields, the acknowledgement and the review request."""
    ensure_fields(r)
    who = by or records.person_name(r.employee) or "Employee"
    if not r.stage_history:
        records.set_stage(r, "submitted", by=who, actor_type="hr" if r.source == "hr_offline" else "employee")
    records.set_stage(r, "under_review", by="System")
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        "submitted",
        f"Resignation submitted ({r.ref_no})",
        actor_type="hr" if r.source == "hr_offline" else "employee",
        actor_name=who,
        detail=("Registered offline by HR" if r.source == "hr_offline" else "From the employee's app"),
    )
    s = records.settings_row()
    issued = []
    if s.enabled:
        try:
            with transaction.atomic():
                issued = _issue(r, s.letters_on_submit, by="System")
        except Exception:
            logger.exception("Letters on submit failed for resignation %s", r.pk)
    automation.plan_submission(r, [x.pk for x in issued], by=who)


def on_advanced(r, request=None) -> None:
    """The HOD / HR pipeline passed the request on: the next approver's review request + reminder."""
    records.refresh_stage(r)
    automation.plan_review_request(r)


def on_workflow_approved(r, actor_name: str, request=None) -> bool:
    """The final HOD / HR approval (resolve_resignation). Returns True when management still has to decide."""
    ensure_fields(r)
    s = records.settings_row()
    if s.require_md_approval:
        r.md_status = "pending"
        _save(r, "md_status")
        records.set_stage(r, "md_review", by=actor_name or "System")
        automation.plan_review_request(r, by=actor_name)
        return True
    accept(r, by=actor_name or "System", request=request)
    return False


def on_rejected(r, actor_name: str = "") -> None:
    automation.cancel_all(r, "The resignation was rejected")
    for purpose, ref_type, ids in _links(r):
        for ref_id in ids:
            portal.revoke(ref_type, ref_id, purpose)
    records.set_stage(r, "rejected", by=actor_name or "System")


def _links(r):
    return [
        (C.PORTAL_PURPOSE, C.REF_TYPE, [r.pk]),
        (C.CLEARANCE_PURPOSE, C.CLEARANCE_REF_TYPE, list(r.clearance_tasks.values_list("id", flat=True))),
    ]


# ─────────────────────────── management and the acceptance ───────────────────────────


def accept(r, *, by: str, request=None) -> None:
    """The resignation is accepted: the confirmed last working day, letters on accept, the clearance tasks, the exit
    portal link and the notice-period plan. The employee stays ACTIVE until Confirm Employee Separation."""
    if r.accepted_at:
        return
    ensure_fields(r)
    r.accepted_at = now()
    r.accepted_by = by
    if not r.confirmed_lwd:
        r.confirmed_lwd = r.requested_lwd or r.computed_lwd or r.last_working_date
    r.last_working_date = r.confirmed_lwd
    _save(r, "accepted_at", "accepted_by", "confirmed_lwd", "last_working_date")
    records.set_stage(r, "accepted", by=by)
    s = records.settings_row()
    issued = []
    if s.enabled:
        try:
            with transaction.atomic():
                issued = _issue(r, s.letters_on_accept, by=by, request=request)
        except Exception:
            logger.exception("Letters on accept failed for resignation %s", r.pk)
        generate_tasks(r, by=by)
        if records.employee_email(r):
            try:
                automation.ensure_exit_link(r, origin=origin(request))
            except Exception:
                logger.exception("Exit portal link failed for resignation %s", r.pk)
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        "accepted",
        f"Resignation accepted: last working day {r.confirmed_lwd.isoformat() if r.confirmed_lwd else '-'}",
        actor_type="md" if r.md_status == "approved" else "hr",
        actor_name=by,
    )
    automation.plan_acceptance(r, [x.pk for x in issued], by=by)
    records.refresh_stage(r, by=by)
    # Recruitment & Workforce (2026-11-30): an accepted resignation is an upcoming vacancy - a draft replacement hiring
    # requirement when Recruitment settings ask for it (never breaks the acceptance: integration.safe)
    from ..recruitment_plus import integration as recruitment

    recruitment.safe(recruitment.on_resignation_accepted, r, by)


def md_decision(r, data, request=None, *, actor_name: str, via: str = "hr"):
    """Management's decision on a resignation waiting in md_review: approve -> accepted, reject -> rejected (a reason
    is required)."""
    from .. import whatsapp_approvals

    if r.md_status != "pending" or r.offboarding_stage not in ("md_review", "withdrawal_requested"):
        raise HrAutomationError("This resignation is not waiting for management's decision.", "not_md_review", 409)
    decision = str(data.get("decision") or "").strip().lower()
    if decision in ("approved", "approve"):
        decision = "approve"
    elif decision in ("rejected", "reject"):
        decision = "reject"
    else:
        raise HrAutomationError("decision must be approve or reject.", "decision", field="decision")
    comment = _text(data, "comment", limit=1000)
    if decision == "reject" and len(comment) < 3:
        raise HrAutomationError(approval.REJECT_REMARK_MESSAGE, approval.REJECT_REMARK_CODE, field="comment")
    lwd = _date(data, "lastWorkingDate", label="The last working day")
    r.md_status = "approved" if decision == "approve" else "rejected"
    r.md_by = actor_name + (" (recorded by HR)" if via == "hr" else "")
    r.md_at = now()
    r.md_comment = comment
    fields = ["md_status", "md_by", "md_at", "md_comment"]
    if decision == "approve" and lwd:
        r.confirmed_lwd = lwd
        fields.append("confirmed_lwd")
    if decision == "reject":
        r.status = "rejected"
        r.rejected_by = "md"
        fields += ["status", "rejected_by"]
    _save(r, *fields)
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        f"md_{decision}d" if decision == "approve" else "md_rejected",
        f"Management {'approved' if decision == 'approve' else 'rejected'} the resignation",
        actor_type="md" if via == "md" else "hr",
        actor_name=r.md_by,
        detail=comment,
    )
    whatsapp_approvals.notify_decision(
        C.WORKFLOW,
        r,
        "approved" if decision == "approve" else "rejected",
        approver=actor_name,
        role="hr",
        comment=comment or None,
    )
    if decision == "approve":
        accept(r, by=actor_name, request=request)
    else:
        on_rejected(r, actor_name)
    if request is not None:
        log_action(
            request,
            "approve" if decision == "approve" else "reject",
            "recruitment",
            record_id=r.pk,
            description=f"Resignation {r.ref_no}: management {decision}d"
            + (f" (recorded by {hr_name(request)})" if via == "hr" else ""),
        )
    return r


# ─────────────────────────── the last working day ───────────────────────────


def _lwd_change(r, new_lwd, *, reason: str, kind: str, by: str, request=None) -> None:
    previous = records.effective_lwd(r)
    r.confirmed_lwd = new_lwd
    r.last_working_date = new_lwd
    r.lwd_history = [
        *(r.lwd_history or []),
        {
            "from": records.iso(previous),
            "to": new_lwd.isoformat(),
            "reason": reason,
            "kind": kind,
            "by": by,
            "at": now().isoformat(),
        },
    ]
    _save(r, "confirmed_lwd", "last_working_date", "lwd_history")
    s = records.settlement_of(r)
    if s is not None and s.status == "draft":
        from .settlement import due_dates

        wages, eligible, gratuity = due_dates(r)
        type(s).objects.filter(pk=s.pk).update(
            lwd=new_lwd, wages_due_date=wages, gratuity_eligible=eligible, gratuity_due_date=gratuity
        )
    issued = []
    if r.accepted_at and records.settings_row().enabled:
        try:
            with transaction.atomic():
                issued = _issue(r, ["lwd_confirmation"], by=by, request=request)
        except Exception:
            logger.exception("The LWD confirmation letter failed for resignation %s", r.pk)
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        "lwd_changed",
        f"Last working day {records.iso(previous) or '-'} -> {new_lwd.isoformat()}",
        actor_type="hr",
        actor_name=by,
        detail=reason,
        data={"kind": kind},
    )
    automation.on_lwd_changed(r, previous, reason, [x.pk for x in issued], by=by)
    records.refresh_stage(r, by=by)


def change_lwd(r, data, request):
    _open(r)
    _not_separated(r)
    new_lwd = _date(data, "date", label="The last working day", required=True)
    reason = _text(data, "reason", required=True, label="The reason", limit=1000)
    if new_lwd < records.submitted_on(r):
        raise HrAutomationError("The last working day can't be before the resignation date.", "date", field="date")
    if new_lwd == records.effective_lwd(r):
        raise HrAutomationError("That is already the last working day.", "unchanged", field="date")
    by = hr_name(request)
    if not r.accepted_at:
        r.requested_lwd = new_lwd
        r.last_working_date = new_lwd
        r.lwd_history = [
            *(r.lwd_history or []),
            {
                "from": None,
                "to": new_lwd.isoformat(),
                "reason": reason,
                "kind": "requested",
                "by": by,
                "at": now().isoformat(),
            },
        ]
        _save(r, "requested_lwd", "last_working_date", "lwd_history")
        activity.log(
            C.MODULE,
            C.REF_TYPE,
            r.pk,
            "lwd_changed",
            f"Requested last working day: {new_lwd.isoformat()}",
            actor_type="hr",
            actor_name=by,
            detail=reason,
        )
    else:
        _lwd_change(r, new_lwd, reason=reason, kind="change", by=by, request=request)
    log_action(
        request,
        "update",
        "recruitment",
        record_id=r.pk,
        description=f"Resignation {r.ref_no}: last working day {new_lwd.isoformat()} ({reason})",
    )
    return r


def early_release(r, data, request):
    """An authorised shorter notice: the earlier last working day, no notice recovery. Needs Settings' early release
    approval right."""
    _open(r)
    _not_separated(r)
    if not r.accepted_at:
        raise HrAutomationError("Early release is approved after the resignation is accepted.", "not_accepted", 409)
    _right(request, records.settings_row().early_release_right or C.WORKFLOW)
    new_lwd = _date(data, "date", label="The release date", required=True)
    reason = _text(data, "reason", required=True, label="The reason", limit=1000)
    current = records.effective_lwd(r)
    if current and new_lwd >= current:
        raise HrAutomationError(
            "An early release date must be before the current last working day.", "date", field="date"
        )
    if new_lwd < records.submitted_on(r):
        raise HrAutomationError("The release date can't be before the resignation date.", "date", field="date")
    by = hr_name(request)
    r.early_release = True
    r.early_release_reason = reason
    r.early_release_approved_by = by
    r.early_release_at = now()
    _save(r, "early_release", "early_release_reason", "early_release_approved_by", "early_release_at")
    _lwd_change(r, new_lwd, reason=f"Early release: {reason}", kind="early_release", by=by, request=request)
    log_action(
        request,
        "approve",
        "recruitment",
        record_id=r.pk,
        description=f"Resignation {r.ref_no}: early release to {new_lwd.isoformat()}",
    )
    return r


def notice_waiver(r, data, request):
    """Record (or withdraw, waive=false) an authorised notice waiver: a short notice is then never recovered."""
    _open(r)
    _not_separated(r)
    _right(request, records.settings_row().waiver_right or C.WORKFLOW)
    waive = _flag(data.get("waive", True), "waive")
    reason = _text(data, "reason", required=waive, label="The reason", limit=1000)
    by = hr_name(request)
    r.notice_waiver = waive
    r.notice_waiver_reason = reason if waive else ""
    r.notice_waiver_approved_by = by if waive else ""
    r.notice_waiver_at = now() if waive else None
    _save(r, "notice_waiver", "notice_waiver_reason", "notice_waiver_approved_by", "notice_waiver_at")
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        "notice_waiver",
        "Notice waived" if waive else "Notice waiver withdrawn",
        actor_type="hr",
        actor_name=by,
        detail=reason,
    )
    log_action(
        request,
        "approve" if waive else "update",
        "recruitment",
        record_id=r.pk,
        description=f"Resignation {r.ref_no}: notice {'waived' if waive else 'waiver withdrawn'}",
    )
    return r


# ─────────────────────────── withdrawal ───────────────────────────


def withdrawal(r, data, request, *, via: str = "hr"):
    """{action: request | approve | reject, reason}. request: the employee asked to withdraw (HR records it, or the exit
    portal). approve: withdrawn - every waiting email cancelled, the links closed, the employee stays as they are (never
    deactivated before the separation); the apps see status "rejected" (rejected_by "withdrawn"). reject: back to where it
    was."""
    _open(r)
    action = str(data.get("action") or ("request" if via == "portal" else "")).strip().lower()
    if action not in ("request", "approve", "reject"):
        raise HrAutomationError("action must be request, approve or reject.", "action", field="action")
    if r.separated_at:
        raise HrAutomationError(
            "The employee is already separated: a withdrawal is no longer possible (a return is a new employment).",
            "already_separated",
            409,
        )
    by = hr_name(request) if via == "hr" else records.person_name(r.employee)
    reason = _text(
        data, "reason", required=action != "approve" or not r.withdrawal_requested_at, label="The reason", limit=1000
    )
    if action == "request":
        if r.withdrawal_requested_at:
            raise HrAutomationError("A withdrawal request is already waiting.", "already_requested", 409)
        r.withdrawal_requested_at = now()
        r.withdrawal_reason = reason
        r.withdrawal_requested_by = by
        _save(r, "withdrawal_requested_at", "withdrawal_reason", "withdrawal_requested_by")
        activity.log(
            C.MODULE,
            C.REF_TYPE,
            r.pk,
            "withdrawal_requested",
            "Withdrawal requested",
            actor_type="employee" if via == "portal" else "hr",
            actor_name=by,
            detail=reason,
        )
        records.refresh_stage(r, by=by)
        return r
    if action == "reject":
        if not r.withdrawal_requested_at:
            raise HrAutomationError("There is no withdrawal request.", "no_request", 409)
        r.withdrawal_requested_at = None
        r.withdrawal_comment = reason
        _save(r, "withdrawal_requested_at", "withdrawal_comment")
        activity.log(
            C.MODULE,
            C.REF_TYPE,
            r.pk,
            "withdrawal_rejected",
            "Withdrawal request declined",
            actor_type="hr",
            actor_name=by,
            detail=reason,
        )
        records.refresh_stage(r, by=by)
        log_action(
            request, "reject", "recruitment", record_id=r.pk, description=f"Resignation {r.ref_no}: withdrawal declined"
        )
        return r
    # approve
    with transaction.atomic():
        r.withdrawn_at = now()
        r.withdrawn_by = by
        r.withdrawal_comment = reason
        if not r.withdrawal_reason:
            r.withdrawal_reason = reason
        r.status = "rejected"
        r.rejected_by = "withdrawn"
        r.hr_comment = (f"Withdrawn: {reason}" if reason else "Withdrawn")[:1000]
        if r.md_status == "pending":
            r.md_status = ""
        _save(
            r,
            "withdrawn_at",
            "withdrawn_by",
            "withdrawal_comment",
            "withdrawal_reason",
            "status",
            "rejected_by",
            "hr_comment",
            "md_status",
        )
        automation.cancel_all(r, "The resignation was withdrawn")
        for purpose, ref_type, ids in _links(r):
            for ref_id in ids:
                portal.revoke(ref_type, ref_id, purpose)
        r.clearance_tasks.filter(status="pending").update(
            status="not_applicable",
            remarks="Resignation withdrawn",
            decided_at=now(),
            decided_via="hr",
            decided_by_name=by,
        )
        records.set_stage(r, "withdrawn", by=by)
    activity.log(
        C.MODULE, C.REF_TYPE, r.pk, "withdrawn", "Resignation withdrawn", actor_type="hr", actor_name=by, detail=reason
    )
    log_action(
        request,
        "approve",
        "recruitment",
        record_id=r.pk,
        description=f"Resignation {r.ref_no}: withdrawal approved (the employee stays active)",
    )
    return r


# ─────────────────────────── handover ───────────────────────────


def clean_handover_items(raw) -> list[dict]:
    if raw in (None, ""):
        return []
    if not isinstance(raw, list):
        raise HrAutomationError("items must be a list.", "items", field="items")
    if len(raw) > 50:
        raise HrAutomationError("At most 50 handover items.", "items", field="items")
    out = []
    for row in raw:
        row = row if isinstance(row, dict) else {}
        item = str(row.get("item") or "").strip()[:300]
        if not item:
            continue
        status = str(row.get("status") or "pending").strip()
        if status not in C.HANDOVER_ITEM_STATUSES:
            raise HrAutomationError("item status: " + ", ".join(C.HANDOVER_ITEM_STATUSES) + ".", "items", field="items")
        out.append(
            {
                "item": item,
                "handedTo": str(row.get("handedTo") or row.get("handed_to") or "").strip()[:200],
                "status": status,
            }
        )
    return out


def save_handover(r, data, *, by: str, via: str, request=None):
    """Write the handover (the employee's portal, or HR on their behalf). `acknowledge` (HR) records the HOD's
    acknowledgement and locks it for the employee."""
    from ..models import Employee, ExitHandover

    _open(r)
    handover, _ = ExitHandover.objects.get_or_create(resignation=r)
    acknowledging = via == "hr" and "acknowledge" in data and _flag(data.get("acknowledge"), "acknowledge")
    if via == "portal" and handover.hod_acknowledged_at:
        raise HrAutomationError("Your Department Head has already acknowledged the handover.", "locked", 423)
    if "summary" in data:
        handover.summary = _text(data, "summary", limit=5000)
    if "items" in data:
        handover.items = clean_handover_items(data.get("items"))
    if via == "hr" and "handedToId" in data:
        emp_id = data.get("handedToId")
        if emp_id in (None, ""):
            handover.handed_to = None
        else:
            other = Employee.objects.filter(pk=emp_id).first()
            if other is None or other.pk == r.employee_id:
                raise HrAutomationError("Choose another employee to hand over to.", "handedToId", field="handedToId")
            handover.handed_to = other
    if not (handover.summary or handover.items) and not acknowledging:
        raise HrAutomationError("Write the handover summary or list the items.", "summary", field="summary")
    if "submit" not in data or _flag(data.get("submit", True), "submit"):
        handover.submitted_at = handover.submitted_at or now()
        handover.submitted_by = by
        handover.submitted_via = via
    if acknowledging and not handover.hod_acknowledged_at:
        handover.hod_acknowledged_at = now()
        handover.hod_acknowledged_by = _text(data, "acknowledgedBy") or by
    handover.save()
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        "handover_saved",
        "Handover acknowledged" if acknowledging else "Handover recorded",
        actor_type="employee" if via == "portal" else "hr",
        actor_name=by,
    )
    if request is not None and via == "hr":
        log_action(
            request,
            "update",
            "recruitment",
            record_id=r.pk,
            description=f"Resignation {r.ref_no}: handover {'acknowledged' if acknowledging else 'recorded'}",
        )
    return handover


# ─────────────────────────── clearance ───────────────────────────


def _department_email(row: dict, r) -> tuple[str, str]:
    """(email, name) of a clearance department for this employee: the HOD's own when the row is automatic."""
    if row.get("auto") or row.get("key") == "hod":
        hod = records.employee_hod(r.employee)
        address = records.hod_email(r.employee)
        if address:
            return address, records.person_name(hod.employee) if hod else ""
    emails = [a for a in str(row.get("email") or "").replace(";", ",").split(",") if records.valid_email(a.strip())]
    return (emails[0].strip() if emails else ""), str(row.get("contactName") or "")


def generate_tasks(r, *, by: str, regenerate: bool = False) -> int:
    """One task per Settings clearance department (created once; `regenerate` adds departments added to Settings since
    and refreshes the addresses of pending ones). Returns how many were created."""
    from ..models import ExitClearanceTask

    have = {t.dept_key: t for t in r.clearance_tasks.all()}
    created = 0
    for i, row in enumerate(records.settings_row().clearance_departments or []):
        key = str(row.get("key") or "").strip()
        if not key:
            continue
        email, name = _department_email(row, r)
        task = have.get(key)
        if task is None:
            ExitClearanceTask.objects.create(
                resignation=r,
                dept_key=key,
                label=str(row.get("label") or key)[:200],
                instructions=str(row.get("instructions") or "")[:1000],
                assignee_name=name,
                assignee_email=email,
                required=bool(row.get("required", True)),
                sort=i,
            )
            created += 1
        elif regenerate and task.status == "pending" and email and email != task.assignee_email:
            task.assignee_email, task.assignee_name = email, name or task.assignee_name
            task.save(update_fields=["assignee_email", "assignee_name", "updated_at"])
    if created:
        activity.log(
            C.MODULE,
            C.REF_TYPE,
            r.pk,
            "clearance_created",
            f"{created} clearance task(s) created",
            actor_type="hr" if by and by != "System" else "system",
            actor_name=by if by != "System" else "",
        )
    return created


def clearance_action(r, data, request):
    """{action: generate | regenerate | add | send, ...}: create the tasks, add a custom department ({label*, email,
    assigneeName, instructions, deptKey?}), or send every pending department its request now."""
    from ..models import ExitClearanceTask

    _open(r)
    if not r.accepted_at:
        raise HrAutomationError("Clearance starts after the resignation is accepted.", "not_accepted", 409)
    action = str(data.get("action") or "generate").strip().lower()
    by = hr_name(request)
    if action in ("generate", "regenerate"):
        n = generate_tasks(r, by=by, regenerate=action == "regenerate")
        if n and not r.separated_at:
            for task in r.clearance_tasks.filter(status="pending", requested_at__isnull=True):
                automation.plan_task(r, task)
    elif action == "add":
        label = _text(data, "label", required=True, label="The department")
        email = _text(data, "email")
        if email and not records.valid_email(email):
            raise HrAutomationError(f"'{email}' is not a valid email address.", "invalid_email", field="email")
        key = _text(data, "deptKey") or "custom_" + "".join(ch if ch.isalnum() else "_" for ch in label.lower())[:30]
        if r.clearance_tasks.filter(dept_key=key).exists():
            raise HrAutomationError("This department is already on the list.", "duplicate", 409)
        task = ExitClearanceTask.objects.create(
            resignation=r,
            dept_key=key,
            label=label,
            instructions=_text(data, "instructions", limit=1000),
            assignee_name=_text(data, "assigneeName"),
            assignee_email=email,
            custom=True,
            sort=(r.clearance_tasks.order_by("-sort").values_list("sort", flat=True).first() or 0) + 1,
        )
        activity.log(
            C.MODULE, C.REF_TYPE, r.pk, "clearance_added", f"Clearance added: {label}", actor_type="hr", actor_name=by
        )
        if _flag(data.get("sendNow", True), "sendNow") and email:
            automation.plan_task(r, task, now_too=True)
    elif action == "send":
        pending = list(r.clearance_tasks.filter(status="pending"))
        if not pending:
            raise HrAutomationError("No department is pending.", "nothing_pending", 409)
        for task in pending:
            automation.plan_task(r, task, now_too=True)
        activity.log(
            C.MODULE,
            C.REF_TYPE,
            r.pk,
            "clearance_sent",
            f"Clearance requests sent to {len(pending)} department(s)",
            actor_type="hr",
            actor_name=by,
        )
    else:
        raise HrAutomationError("action must be generate, regenerate, add or send.", "action", field="action")
    records.refresh_stage(r, by=by)
    log_action(
        request, "update", "recruitment", record_id=r.pk, description=f"Resignation {r.ref_no}: clearance {action}"
    )
    return r


def _clean_upload(upload) -> tuple[str, bytes, str] | None:
    if upload is None:
        return None
    name = os.path.basename(str(getattr(upload, "name", "") or "file").replace("\\", "/"))
    ext = os.path.splitext(name)[1].lower()
    if ext not in EVIDENCE_TYPES:
        raise HrAutomationError("Upload a PDF, JPG or PNG file.", "file_type", field="file")
    if (getattr(upload, "size", 0) or 0) > EVIDENCE_MAX:
        raise HrAutomationError("The file is larger than 10 MB.", "file_too_large", field="file")
    content = upload.read()
    if not content:
        raise HrAutomationError("The file is empty.", "file", field="file")
    from ..image_compress import sniff

    if ext == ".pdf" and not content.startswith(b"%PDF"):
        raise HrAutomationError("That file is not a PDF.", "file_type", field="file")
    if ext != ".pdf" and sniff(content) not in ("image/jpeg", "image/png"):
        raise HrAutomationError("That file is not a JPG or PNG picture.", "file_type", field="file")
    return name, content, EVIDENCE_TYPES[ext]


def decide_task(r, task_id, data, upload, *, by: str, via: str, request=None):
    """A department's answer (portal), or HR's on its behalf: status pending | cleared | issue_found | not_applicable,
    remarks (required for issue_found / not_applicable from HR), an optional file. A decided task stops its reminders."""
    task = r.clearance_tasks.filter(pk=task_id).first()
    if task is None:
        raise HrAutomationError("Clearance task not found.", "not_found", 404)
    if r.withdrawn_at or r.offboarding_stage in ("rejected", "withdrawn"):
        raise HrAutomationError("This resignation is closed.", "closed", 409)
    if r.completed_at:
        raise HrAutomationError("The offboarding is completed.", "closed", 409)
    status = str(data.get("status") or "").strip()
    if status not in C.CLEARANCE_STATUSES:
        raise HrAutomationError("status: " + ", ".join(C.CLEARANCE_STATUSES) + ".", "status", field="status")
    remarks = _text(data, "remarks", limit=2000)
    if status == "issue_found" and not remarks:
        raise HrAutomationError("Describe the issue found.", "remarks", field="remarks")
    clean = _clean_upload(upload)
    task.status = status
    task.remarks = remarks
    task.decided_by_name = by[:200]
    task.decided_via = via
    task.decided_at = now() if status != "pending" else None
    if clean:
        name, content, _mime = clean
        task.file.save(name, ContentFile(content), save=False)
        task.file_name = name
    task.save()
    if status != "pending":
        stop_task_emails(r, task, f"{task.label} answered")
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        "clearance_decided",
        f"{task.label}: {C.CLEARANCE_LABEL.get(status, status)}",
        actor_type="department" if via == "portal" else "hr",
        actor_name=by,
        detail=remarks,
        data={"taskId": task.pk},
    )
    records.refresh_stage(r, by="System")
    if request is not None and via == "hr":
        log_action(
            request,
            "update",
            "recruitment",
            record_id=r.pk,
            description=f"Resignation {r.ref_no}: clearance {task.label} -> {status} (on behalf)",
        )
    return task


def stop_task_emails(r, task, reason: str) -> int:
    """Cancel the waiting clearance request / reminder of one department (its reminders stop once it answered)."""
    from ..models import AutomationJob as J

    return J.objects.filter(
        module=C.MODULE,
        ref_type=C.REF_TYPE,
        ref_id=r.pk,
        stage="clearance",
        status=J.STATUS_SCHEDULED,
        params__taskId=task.pk,
    ).update(status=J.STATUS_CANCELLED, cancelled_reason=reason, updated_at=now())


def resend_task(r, task_id, request):
    task = r.clearance_tasks.filter(pk=task_id).first()
    if task is None:
        raise HrAutomationError("Clearance task not found.", "not_found", 404)
    if task.status != "pending":
        raise HrAutomationError("This department already answered.", "already_decided", 409)
    data = request.data if request is not None and hasattr(request.data, "get") else {}
    email = _text(data, "email")
    if email:
        if not records.valid_email(email):
            raise HrAutomationError(f"'{email}' is not a valid email address.", "invalid_email", field="email")
        task.assignee_email = email
        task.save(update_fields=["assignee_email", "updated_at"])
    if not records.valid_email(task.assignee_email):
        raise HrAutomationError("Add the department's email first.", "no_email", field="email")
    automation.issue_task_link(task, by=hr_name(request), origin=origin(request))
    automation.plan_task(r, task, now_too=True)
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        "clearance_resent",
        f"Clearance link sent again: {task.label}",
        actor_type="hr",
        actor_name=hr_name(request),
    )
    return task


# ─────────────────────────── the settlement's external reviewers ───────────────────────────


def after_settlement_step(r, settlement, *, request=None, by: str = ""):
    """When the settlement now waits for a chain step with an external email, that reviewer gets a secure link (portal
    purpose settlement_review, 14 days) and the review email. Returns the link (None when HR decides the step)."""
    from ..models import FinalSettlement
    from .settlement import next_step

    step = next_step(settlement)
    emails = [a.strip() for a in str((step or {}).get("email") or "").replace(";", ",").split(",") if a.strip()]
    emails = [a for a in emails if records.valid_email(a)]
    if step is None or not emails:
        portal.revoke(C.REVIEW_REF_TYPE, settlement.pk, C.REVIEW_PURPOSE)
        return None
    link, token = portal.issue_link(
        C.REVIEW_PURPOSE, C.REVIEW_REF_TYPE, settlement.pk, emails[0], created_by=by or hr_name(request), days=14
    )
    url = f"{origin(request) or automation.known_origin(r)}{portal.ROUTES[C.REVIEW_PURPOSE]}/{token}"
    settlement.review_link_enc = automation._crypto().encrypt(url)
    FinalSettlement.objects.filter(pk=settlement.pk).update(review_link_enc=settlement.review_link_enc)
    automation.plan_settlement_review(r, settlement, step, by=by or hr_name(request))
    return link


# ─────────────────────────── letters ───────────────────────────


def issue_letters(r, data, request):
    """Issue chosen offboarding templates ({templateKeys*, send?}). A salary letter (the F&F statement) needs salary
    access (403 salary_hidden) and a prepared settlement. After the separation `send` emails them to the former
    employee (offboarding_documents_ready)."""
    from .settlement import approved

    if r.offboarding_stage in ("rejected", "withdrawn"):
        raise HrAutomationError("This resignation is closed.", "closed", 409)
    letters.ensure_defaults()
    keys = data.get("templateKeys")
    if not isinstance(keys, list) or not keys:
        raise HrAutomationError("Choose the letters to issue.", "templateKeys", field="templateKeys")
    keys = list(dict.fromkeys(str(k) for k in keys))
    templates = records.letter_templates(keys)
    unknown = [k for k in keys if k not in templates]
    if unknown:
        raise HrAutomationError(f"Unknown letter template: {', '.join(unknown)}.", "template", field="templateKeys")
    inactive = [templates[k].name for k in keys if not templates[k].is_active]
    if inactive:
        raise HrAutomationError(f"Switched off: {', '.join(inactive)}.", "inactive", 409)
    from ..hr_automation.views import _uses_salary

    salary_letters = [templates[k].name for k in keys if _uses_salary(templates[k])]
    if salary_letters and not salary_visible(request):
        raise HrAutomationError(
            f"Your account may not see salaries, so it can't issue: {', '.join(salary_letters)}.", "salary_hidden", 403
        )
    if "fnf_statement" in keys and not approved(records.settlement_of(r)):
        raise HrAutomationError("The F&F statement is issued once the settlement is approved.", "not_approved", 409)
    send = _flag(data.get("send", False), "send")
    by = hr_name(request)
    with transaction.atomic():
        issued = _issue(r, keys, by=by, request=request)
    if send and issued:
        automation.on_documents(r, [x.pk for x in issued], by=by)
    log_action(
        request,
        "letter_issue",
        "recruitment",
        record_id=r.pk,
        description=f"Resignation {r.ref_no}: " + ", ".join(x.ref_no for x in issued),
    )
    return issued


# ─────────────────────────── Confirm Employee Separation ───────────────────────────


def record_check(r, data, request):
    """Tick a separation check HR confirms by hand: {check: attendance_reviewed, done: bool}."""
    check = str(data.get("check") or "").strip()
    if check != "attendance_reviewed":
        raise HrAutomationError("check must be attendance_reviewed.", "check", field="check")
    done = _flag(data.get("done", True), "done")
    saved = dict(r.separation_checks or {})
    by = hr_name(request)
    if done:
        saved["attendanceReviewed"] = {"by": by, "at": now().isoformat()}
    else:
        saved.pop("attendanceReviewed", None)
    r.separation_checks = saved
    _save(r, "separation_checks")
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        "check_recorded",
        "Final attendance reviewed" if done else "Final attendance review cleared",
        actor_type="hr",
        actor_name=by,
    )
    return r


def _end_shift(emp, lwd) -> int:
    """End the employee's open shift assignment(s) at the last working day."""
    from django.db.models import Q

    from ..models import EmployeeShiftAssignment

    return (
        EmployeeShiftAssignment.objects.filter(employee=emp, effective_from__lte=lwd)
        .filter(Q(effective_to__isnull=True) | Q(effective_to__gt=lwd))
        .update(effective_to=lwd)
    )


def separate(r, data, request):
    """Confirm Employee Separation: one transaction, idempotent (a separated resignation answers again, nothing done
    twice). Employee.status = "inactive" (what the apps, payroll and attendance already understand), the shift ended at
    the last working day, sessions / pushes / live tracking stopped, the follow-up tasks, stage separated; after the
    commit the letters on separation, the relieved email. Needs the approval right separation_confirm (the view checks).
    Returns (r, created)."""
    from ..models import EmployeeLoginSession, OffboardingTask, PushToken, ResignationRequest

    clearance_note = _text(data, "clearanceNote", limit=1000)
    reassign_later = _flag(data.get("reassignLater", False), "reassignLater")
    attendance_reviewed = _flag(data.get("attendanceReviewed", False), "attendanceReviewed")
    waivers_raw = data.get("waivers") if isinstance(data.get("waivers"), dict) else {}
    waivers = {
        k: str(v or "").strip()[:500]
        for k, v in waivers_raw.items()
        if k == "personal_email_verified" and str(v or "").strip()
    }
    by = hr_name(request)
    with transaction.atomic():
        r = (
            ResignationRequest.objects.select_for_update(of=("self",))
            .select_related("employee__department", "employee__designation", "employee__branch")
            .get(pk=r.pk)
        )
        if r.separated_at:
            return r, False
        if r.withdrawn_at or r.offboarding_stage in ("rejected", "withdrawn"):
            raise HrAutomationError("This resignation is closed.", "closed", 409)
        if r.withdrawal_requested_at:
            raise HrAutomationError("Decide the withdrawal request first.", "withdrawal_pending", 409)
        checks = records.validation(
            r,
            clearance_note=clearance_note,
            reassign_later=reassign_later,
            waivers=waivers,
            attendance_reviewed=attendance_reviewed,
        )
        failing = [c for c in checks if not c["ok"]]
        if failing:
            raise HrAutomationError(
                "Complete every check before confirming the separation: " + ", ".join(c["label"] for c in failing),
                "validation_failed",
                409,
                checks=failing,
            )
        lwd = records.effective_lwd(r)
        emp = r.employee
        type(emp).objects.filter(pk=emp.pk).update(status="inactive", location_tracking_enabled=False)
        shifts_ended = _end_shift(emp, lwd)
        sessions = EmployeeLoginSession.objects.filter(employee=emp, revoked_at__isnull=True).update(
            revoked_at=now(), revoked_reason="separated"
        )
        PushToken.objects.filter(employee=emp).delete()
        for key, label in C.TASKS:
            OffboardingTask.objects.get_or_create(resignation=r, key=key, defaults={"label": label})
        heads = records.headed_departments(emp)
        if heads and reassign_later:
            OffboardingTask.objects.get_or_create(
                resignation=r,
                key=C.REASSIGN_TASK[0],
                defaults={"label": C.REASSIGN_TASK[1], "notes": ", ".join(h["name"] for h in heads)},
            )
        saved = dict(r.separation_checks or {})
        if attendance_reviewed and not saved.get("attendanceReviewed"):
            saved["attendanceReviewed"] = {"by": by, "at": now().isoformat()}
        if clearance_note:
            saved["clearanceNote"] = clearance_note
        if waivers:
            saved["waivers"] = {**(saved.get("waivers") or {}), **waivers}
        if reassign_later:
            saved["reassignLater"] = True
        saved["shiftsEnded"] = shifts_ended
        saved["sessionsRevoked"] = sessions
        r.separation_checks = saved
        r.separated_at = now()
        r.separated_by = by
        r.separation_effective_date = lwd
        _save(r, "separation_checks", "separated_at", "separated_by", "separation_effective_date")
        records.set_stage(r, "separated", by=by)
    # after the commit: none of this can undo the separation
    issued = []
    s = records.settings_row()
    try:
        with transaction.atomic():
            issued = _issue(r, s.letters_on_separation, by=by, request=request)
    except Exception:
        logger.exception("Letters on separation failed for resignation %s", r.pk)
        activity.log(C.MODULE, C.REF_TYPE, r.pk, "letters_failed", "The letters on separation could not be issued")
    try:
        if records.employee_email(r):
            automation.ensure_exit_link(r, origin=origin(request))
    except Exception:
        logger.exception("Exit portal link failed at separation of resignation %s", r.pk)
    automation.on_separated(r, [x.pk for x in issued], by=by)
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        "separated",
        f"Employee separated effective {lwd.isoformat()}",
        actor_type="hr",
        actor_name=by,
        detail=(f"Pending clearance noted: {clearance_note}" if clearance_note else ""),
        data={"employeeId": r.employee_id},
    )
    log_action(
        request,
        "update",
        "employees",
        record_id=r.employee_id,
        description=f"Employee {r.employee.employee_code} separated (resignation {r.ref_no}), effective "
        f"{lwd.isoformat()}: status inactive",
        old_values={"status": "active"},
        new_values={"status": "inactive"},
    )
    log_action(
        request,
        "update",
        "recruitment",
        record_id=r.pk,
        description=f"Resignation {r.ref_no}: Confirm Employee Separation",
    )
    return r, True


def complete(r, data, request):
    """Offboarding completed: separated, the settlement paid (or HR's reason to close without one), the farewell letter +
    email, the settlement closed, every waiting email stopped."""
    from ..models import FinalSettlement

    if r.completed_at:
        raise HrAutomationError("The offboarding is already completed.", "already_completed", 409)
    if not r.separated_at:
        raise HrAutomationError("Confirm the separation first.", "not_separated", 409)
    s = records.settlement_of(r)
    reason = _text(data, "reason", limit=1000)
    if not (s and s.status in ("paid", "closed")) and not reason:
        raise HrAutomationError(
            "The settlement is not paid. Give a reason to complete without it.", "settlement_pending", 409
        )
    by = hr_name(request)
    r.completed_at = now()
    r.completed_by = by
    _save(r, "completed_at", "completed_by")
    if s is not None and s.status == "paid":
        FinalSettlement.objects.filter(pk=s.pk).update(
            status="closed",
            history=[
                *(s.history or []),
                {"stage": "closed", "by": by, "at": now().isoformat(), "comment": "Offboarding completed"},
            ],
        )
    records.set_stage(r, "completed", by=by)
    issued = []
    try:
        with transaction.atomic():
            issued = _issue(r, ["farewell_letter"], by=by, request=request)
    except Exception:
        logger.exception("The farewell letter failed for resignation %s", r.pk)
    automation.on_completed(r, [x.pk for x in issued], by=by)
    activity.log(
        C.MODULE, C.REF_TYPE, r.pk, "completed", "Offboarding completed", actor_type="hr", actor_name=by, detail=reason
    )
    log_action(request, "update", "recruitment", record_id=r.pk, description=f"Resignation {r.ref_no}: completed")
    return r


def update_task(r, task_id, data, request):
    task = r.offboarding_tasks.filter(pk=task_id).first()
    if task is None:
        raise HrAutomationError("Task not found.", "not_found", 404)
    by = hr_name(request)
    if "status" in data:
        status = _text(data, "status")
        if status not in ("open", "done"):
            raise HrAutomationError("status must be open or done.", "status", field="status")
        if status != task.status:
            task.status = status
            task.done_by, task.done_at = (by, now()) if status == "done" else ("", None)
    if "notes" in data:
        task.notes = _text(data, "notes", limit=NOTE_MAX)
    task.save()
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        "task_updated",
        f"{task.label}: {task.status}",
        actor_type="hr",
        actor_name=by,
        detail=task.notes,
    )
    return task


def send_portal_link(r, data, request):
    """A new exit portal link (the old one closed) e-mailed to the employee ({email?}: a different address)."""
    if r.offboarding_stage in ("rejected", "withdrawn"):
        raise HrAutomationError("This resignation is closed.", "closed", 409)
    email = _text(data, "email")
    if email and not records.valid_email(email):
        raise HrAutomationError(f"'{email}' is not a valid email address.", "invalid_email", field="email")
    address = email or records.employee_email(r)
    if not address:
        raise HrAutomationError("The employee has no email address: give one.", "no_email", field="email")
    by = hr_name(request)
    automation.issue_exit_link(r, by=by, origin=origin(request), email=address)
    if r.separated_at:
        email_type = "offboarding_relieved"
    elif r.accepted_at:
        email_type = "offboarding_accepted"
    else:
        email_type = "offboarding_acknowledgement"
    automation.schedule(r, "portal", f"portal_link:{int(now().timestamp())}", email_type, [address], created_by=by)
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        "portal_link_sent",
        f"New exit portal link sent to {address}",
        actor_type="hr",
        actor_name=by,
    )
    log_action(
        request,
        "update",
        "recruitment",
        record_id=r.pk,
        description=f"Resignation {r.ref_no}: new exit portal link sent",
    )
    return r


# ─────────────────────────── offline registration ───────────────────────────


def register_offline(data, upload, request):
    """HR records a resignation received outside the apps, with the evidence (a PDF / photo of the letter)."""
    from ..models import Employee, ResignationRequest

    approval.require_enabled(C.WORKFLOW)
    try:
        employee_id = int(str(data.get("employeeId") or "").strip())
    except ValueError:
        raise HrAutomationError("Choose the employee.", "employeeId", field="employeeId")
    emp = Employee.objects.select_related("department", "designation", "branch").filter(pk=employee_id).first()
    branch = get_branch_scope(request)
    if emp is None or (branch is not None and emp.branch_id != branch):
        raise HrAutomationError("Employee not found.", "not_found", 404)
    if emp.employment_type != "staff":
        raise HrAutomationError("Staff Offboarding is for staff employees only.", "staff_only", field="employeeId")
    if emp.status != "active":
        raise HrAutomationError("This employee is not active.", "not_active", field="employeeId")
    if (
        ResignationRequest.objects.filter(employee=emp, status__in=["pending", "dept_approved"]).exists()
        or ResignationRequest.objects.filter(
            employee=emp, status="approved", separated_at__isnull=True, withdrawn_at__isnull=True
        ).exists()
    ):
        raise HrAutomationError("This employee already has a resignation in progress.", "open_resignation", 409)
    reason = _text(data, "reason", required=True, label="The reason", limit=2000)
    submitted = _date(data, "submittedOn", label="The resignation date") or ist_today()
    if submitted > ist_today():
        raise HrAutomationError("The resignation date can't be in the future.", "submittedOn", field="submittedOn")
    requested = _date(data, "requestedLwd", label="The requested last working day") or _date(
        data, "lastWorkingDate", label="The requested last working day"
    )
    if requested and requested < submitted:
        raise HrAutomationError(
            "The last working day can't be before the resignation date.", "requestedLwd", field="requestedLwd"
        )
    clean = _clean_upload(upload)
    if clean is None:
        raise HrAutomationError("Attach the resignation letter (PDF, JPG or PNG).", "evidence", field="evidence")
    first = approval.get_config(C.WORKFLOW).steps[0].roles
    by = hr_name(request)
    with transaction.atomic():
        r = ResignationRequest.objects.create(
            employee=emp,
            reason=reason,
            last_working_date=requested,
            status=approval.project_status(C.WORKFLOW, first),
            approval_trail=[],
            source="hr_offline",
            submitted_on=submitted,
            requested_lwd=requested,
            registered_by=by,
            hr_remarks=_text(data, "remarks", limit=2000),
        )
        name, content, _mime = clean
        r.evidence.save(name, ContentFile(content), save=False)
        r.evidence_name = name
        _save(r, "evidence", "evidence_name")
        on_submitted(r, request, by=by)
    if approval.HOD in first:
        from ..recruitment_views import _notify_dept_heads

        try:
            _notify_dept_heads(r)  # the HOD's push / WhatsApp, as for a resignation from the app
        except Exception:
            logger.exception("HOD notice failed for resignation %s", r.pk)
    log_action(
        request,
        "create",
        "recruitment",
        record_id=r.pk,
        description=f"Resignation {r.ref_no} registered offline for {emp.employee_code}",
    )
    return r


# ─────────────────────────── settings ───────────────────────────

LIMITS = {
    "defaultNoticeDays": ("default_notice_days", 0, 180),
    "approvalReminderHours": ("approval_reminder_hours", 1, 240),
    "gratuityMinYears": ("gratuity_min_years", 0, 40),
    "wagesDueWorkingDays": ("wages_due_working_days", 0, 30),
    "gratuityDueDays": ("gratuity_due_days", 0, 90),
    "exitPortalDays": ("exit_portal_days", 7, 365),
}
FLAGS = {
    "enabled": "enabled",
    "requireMdApproval": "require_md_approval",
    "exitInterviewEnabled": "exit_interview_enabled",
    "leaveEncashmentEnabled": "leave_encashment_enabled",
    "compEncashmentEnabled": "comp_encashment_enabled",
    "separationReminder": "separation_reminder",
}


def _letter_keys(raw, key) -> list[str]:
    from ..models import LetterTemplate

    if not isinstance(raw, list):
        raise HrAutomationError(f"{key} must be a list of letter template keys.", key, field=key)
    keys = list(dict.fromkeys(str(k) for k in raw))
    known = set(LetterTemplate.objects.filter(module=C.MODULE, key__in=keys).values_list("key", flat=True))
    unknown = [k for k in keys if k not in known]
    if unknown:
        raise HrAutomationError(f"Unknown letter template: {', '.join(unknown)}.", key, field=key)
    return keys


def _clearance_departments(raw) -> list[dict]:
    import re

    if not isinstance(raw, list) or not raw:
        raise HrAutomationError("clearanceDepartments must be a list.", "clearanceDepartments")
    if len(raw) > 20:
        raise HrAutomationError("At most 20 clearance departments.", "clearanceDepartments")
    out, seen = [], set()
    for row in raw:
        row = row if isinstance(row, dict) else {}
        key = str(row.get("key") or "").strip()
        label = str(row.get("label") or "").strip()
        if not re.fullmatch(r"[a-z][a-z0-9_]{1,39}", key):
            raise HrAutomationError(
                f"Department key '{key}': small letters, digits and _ only.", "clearanceDepartments"
            )
        if key in seen:
            raise HrAutomationError(f"Department key '{key}' is listed twice.", "clearanceDepartments")
        if not label or len(label) > 120:
            raise HrAutomationError(
                f"Department '{key}' needs a name (at most 120 characters).", "clearanceDepartments"
            )
        emails = [a.strip() for a in str(row.get("email") or "").replace(";", ",").split(",") if a.strip()]
        bad = [a for a in emails if not records.valid_email(a)]
        if bad:
            raise HrAutomationError(
                f"'{bad[0]}' is not a valid email address.", "invalid_email", field="clearanceDepartments"
            )
        seen.add(key)
        out.append(
            {
                "key": key,
                "label": label,
                "email": ", ".join(emails),
                "auto": bool(row.get("auto", False)),
                "required": bool(row.get("required", True)),
                "instructions": str(row.get("instructions") or "").strip()[:500],
                "contactName": str(row.get("contactName") or "").strip()[:120],
            }
        )
    return out


def _notice_by_designation(raw) -> list[dict]:
    from ..models import Designation

    if not isinstance(raw, list):
        raise HrAutomationError("noticeByDesignation must be a list.", "noticeByDesignation")
    out, seen = [], set()
    for row in raw:
        row = row if isinstance(row, dict) else {}
        try:
            designation_id = int(row.get("designationId"))
            days = int(row.get("days"))
        except (TypeError, ValueError):
            raise HrAutomationError("Each row needs designationId and days.", "noticeByDesignation")
        if not 0 <= days <= 180:
            raise HrAutomationError("Notice days must be between 0 and 180.", "noticeByDesignation")
        if designation_id in seen:
            raise HrAutomationError("A designation is listed twice.", "noticeByDesignation")
        if not Designation.objects.filter(pk=designation_id).exists():
            raise HrAutomationError(f"Designation {designation_id} not found.", "noticeByDesignation")
        seen.add(designation_id)
        out.append({"designationId": designation_id, "days": days})
    return out


def _reminder_offsets(raw) -> dict:
    if not isinstance(raw, dict):
        raise HrAutomationError("reminderOffsets must be an object.", "reminderOffsets")
    out = dict(C.DEFAULT_REMINDER_OFFSETS)
    for key, value in raw.items():
        if key not in C.REMINDER_KEYS:
            raise HrAutomationError(f"Unknown reminder: {key}.", "reminderOffsets")
        try:
            days = int(value)
        except (TypeError, ValueError):
            days = -1
        if not 0 <= days <= 90:
            raise HrAutomationError(f"{key}: 0-90 days before the last working day.", "reminderOffsets")
        out[key] = days
    return out


def _settlement_chain(raw) -> list[dict]:
    if not isinstance(raw, list):
        raise HrAutomationError("settlementChain must be a list.", "settlementChain")
    by_key = {}
    for row in raw:
        row = row if isinstance(row, dict) else {}
        key = row.get("key")
        if key not in C.CHAIN_STEPS:
            raise HrAutomationError("Chain steps: " + ", ".join(C.CHAIN_STEPS) + ".", "settlementChain")
        emails = [a.strip() for a in str(row.get("email") or "").replace(";", ",").split(",") if a.strip()]
        bad = [a for a in emails if not records.valid_email(a)]
        if bad:
            raise HrAutomationError(
                f"'{bad[0]}' is not a valid email address.", "invalid_email", field="settlementChain"
            )
        by_key[key] = {
            "key": key,
            "label": str(row.get("label") or C.STEP_LABEL[key]).strip()[:80],
            "enabled": bool(row.get("enabled", True)),
            "email": ", ".join(emails),
        }
    return [by_key.get(k) or {**d} for k, d in ((d["key"], d) for d in C.default_settlement_chain())]


def update_settings(data, request):
    from .. import hr_access
    from ..models import OffboardingSettings

    if get_branch_scope(request) is not None:
        raise HrAutomationError(
            "These settings are company-wide: a branch login can look but not change them.", "branch_scope", 403
        )
    letters.ensure_defaults()
    row = OffboardingSettings.get()
    fields = {}
    for key, (attr, lo, hi) in LIMITS.items():
        if key in data:
            fields[attr] = _int(data, key, lo, hi)
    for key, attr in FLAGS.items():
        if key in data:
            fields[attr] = _flag(data[key], key)
    if "noticeBasis" in data:
        basis = str(data.get("noticeBasis") or "")
        if basis not in C.NOTICE_BASES:
            raise HrAutomationError("noticeBasis: calendar or working.", "noticeBasis", field="noticeBasis")
        fields["notice_basis"] = basis
    if "gratuityRounding" in data:
        rounding = str(data.get("gratuityRounding") or "")
        if rounding not in ("six_months", "completed"):
            raise HrAutomationError("gratuityRounding: six_months or completed.", "gratuityRounding")
        fields["gratuity_rounding"] = rounding
    for key, attr in (("earlyReleaseRight", "early_release_right"), ("waiverRight", "waiver_right")):
        if key in data:
            value = str(data.get(key) or "")
            if value not in hr_access.KIND_BY_KEY:
                raise HrAutomationError(
                    f"{key} must be an approval right (Account Management -> Approvals).", key, field=key
                )
            fields[attr] = value
    if "noticeByDesignation" in data:
        fields["notice_by_designation"] = _notice_by_designation(data["noticeByDesignation"])
    if "clearanceDepartments" in data:
        fields["clearance_departments"] = _clearance_departments(data["clearanceDepartments"])
    if "reminderOffsets" in data:
        fields["reminder_offsets"] = _reminder_offsets(data["reminderOffsets"])
    if "settlementChain" in data:
        fields["settlement_chain"] = _settlement_chain(data["settlementChain"])
    for key, attr in (
        ("lettersOnSubmit", "letters_on_submit"),
        ("lettersOnAccept", "letters_on_accept"),
        ("lettersOnSeparation", "letters_on_separation"),
    ):
        if key in data:
            fields[attr] = _letter_keys(data[key], key)
    for attr, value in fields.items():
        setattr(row, attr, value)
    row.staff_only = True
    row.updated_by = hr_name(request)
    row.save()
    log_action(
        request,
        "update",
        "recruitment",
        record_id=row.pk,
        description="Offboarding settings saved",
        new_values={k: v for k, v in fields.items() if k not in ("clearance_departments",)},
    )
    return row
