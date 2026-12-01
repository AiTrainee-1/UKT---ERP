"""
WhatsApp messages for approval decisions -one place for every approval workflow.

    leave / permission / casual leave / missing punch / outpass / attendance correction /
    holiday-work compensation / resignation / advance / other employee requests

Each workflow has a small *builder* that turns its own record into the common shape the
"Approval - Approved" / "Approval - Rejected" wording expects (what was asked for, when, why).
The workflow's approve/reject code then makes ONE call:

    whatsapp_approvals.notify_decision("leave", leave_request, "approved", approver="Meena", role="hr")

To cover a new approval workflow add a builder with `@register("key")` here and
the key to `whatsapp_catalog.APPROVAL_MODULES` -nothing else changes (the switches on the
WhatsApp Control page and the log pick it up from the catalog). Every workflow goes out as the
same two Meta templates (hrms_approval_approved / hrms_approval_rejected); the variables are
sent on one line each (Meta's rule for a template variable).

Geo Attendance (On-Duty) and its punches have their own wording -see whatsapp_notifications.

Only FINAL decisions are announced: an approval that merely passes a request on to the next
stage (Department Head -> HR) stays quiet until HR decides, but any rejection is final and is
sent at once. Failures never reach the caller: every attempt is logged for HR and a broken
message can't block an approval.
"""

import logging
from dataclasses import dataclass
from typing import Callable

from . import whatsapp_service
from .whatsapp_format import (
    date_str as _date,
    flat as _flat,
    full_name as _name,
    join as _join,
    stamp_str as _stamp,
    time_str as _time,
)

logger = logging.getLogger(__name__)

ROLE_LABELS = {"hr": "HR", "dept_head": "Department Head", "system": "System"}


@dataclass
class Summary:
    """What the message says about the original request."""

    employee: object
    request_type: str
    ref_id: int
    date: str = ""
    time: str = ""
    details: str = ""
    reason: str = ""
    requested_on: str = ""
    # For an approved message only: what happens next (e.g. how long an outpass QR is valid).
    next_step: str = ""


_BUILDERS: dict[str, Callable] = {}


def register(module: str):
    """Register the builder for an approval workflow."""

    def wrap(fn):
        _BUILDERS[module] = fn
        return fn

    return wrap


# ── formatting helpers ─────────────────────────────────────────────────────────


def approver_label(name: str, role: str = "") -> str:
    name = (name or "").strip()
    suffix = ROLE_LABELS.get(role, "")
    if name and suffix and suffix.lower() not in name.lower():
        return f"{name} ({suffix})"
    return name or suffix or "HR"


# ── builders ───────────────────────────────────────────────────────────────────


@register("leave")
def _leave(r) -> Summary:
    kind = (r.leave_type_ref.name if r.leave_type_ref_id else (r.type or "leave")).replace("_", " ").title()
    if r.is_half_day:
        days = f"Half day ({r.half_day_slot or 'half'})"
    else:
        n = float(r.total_days or 1)
        days = f"{n:g} day{'s' if n != 1 else ''}"
    when = _date(r.start_date) if r.start_date == r.end_date else f"{_date(r.start_date)} to {_date(r.end_date)}"
    return Summary(
        r.employee,
        "Leave",
        r.id,
        date=when,
        details=_join(f"{kind} ({days})", r.reason),
        reason=r.reason or "",
        requested_on=_stamp(r.created_at),
    )


@register("permission")
def _permission(p) -> Summary:
    from .models import EmployeePermission

    length = f"{p.duration_minutes} min" if p.duration_minutes else ""
    type_label = EmployeePermission.TYPE_LABELS.get(p.type_key, p.type)
    return Summary(
        p.employee,
        "Permission",
        p.id,
        date=_date(p.date),
        time=_time(p.permission_time),
        details=_join(type_label, length, p.reason),
        reason=p.reason or "",
        requested_on=_stamp(p.created_at),
    )


@register("casual_leave")
def _casual_leave(cl) -> Summary:
    return Summary(
        cl.employee,
        "Casual Leave",
        cl.id,
        date=_date(cl.date),
        details=_join("Casual Leave (paid)", cl.reason),
        reason=cl.reason or "",
        requested_on=_stamp(cl.created_at),
    )


@register("missing_punch")
def _missing_punch(r) -> Summary:
    slot = dict(r.PUNCH_SLOT_CHOICES).get(r.punch_slot) or ("Check-In" if r.punch_type == "IN" else "Check-Out")
    return Summary(
        r.employee,
        "Missing Punch",
        r.id,
        date=_date(r.date),
        time=_time(r.punch_time),
        details=_join(slot, r.reason),
        reason=r.reason or "",
        requested_on=_stamp(r.created_at),
    )


@register("outpass")
def _outpass(r) -> Summary:
    kind = dict(r.PASS_TYPE_CHOICES).get(r.pass_type, "")
    back = f"Expected back {_time(r.expected_return_at)}" if r.expected_return_at else ""
    return Summary(
        r.employee,
        "Gate Outpass",
        r.id,
        date=_date(r.created_at),
        time=_time(r.expected_return_at),
        details=_join(kind, r.destination, r.reason, back, sep=" | "),
        reason=r.reason or "",
        requested_on=_stamp(r.created_at),
        next_step="Show your pass QR at the gate within 60 minutes.",
    )


@register("attendance_correction")
def _attendance_correction(r) -> Summary:
    asked = r.requested_values or {}
    status = asked.get("status")
    change = f"Change day to {str(status).replace('_', ' ')}" if status else "Attendance correction"
    if asked.get("option") in ("permission", "late", "casual_leave", "on_duty"):
        change = str(asked.get("typeLabel") or change)  # the 2026-11-02 options: "Permission · Morning Late-In" ...
    return Summary(
        r.employee,
        "Attendance Correction",
        r.id,
        date=_date(r.date),
        details=_join(change, r.reason),
        reason=r.reason or "",
        requested_on=_stamp(r.created_at),
    )


@register("holiday_work")
def _holiday_work(r) -> Summary:
    """Every compensation claim kind (the one claim table, 2026-11-19); holiday work keeps its old wording."""
    kind = getattr(r, "kind", "holiday_work") or "holiday_work"
    shifts = f"{float(r.shifts):g} shift"
    use_date = getattr(r, "use_date", None)  # placed on a chosen date (OT claims v2, 2026-11-30)
    if kind == "ot_allowance":
        return Summary(
            r.employee,
            "OT Late-in Allowance",
            r.id,
            date=_date(r.work_date),
            details=_join(f"Extra hours on this day: {r.minutes or 0} min late-in allowance", r.reason),
            reason=r.reason or "",
            requested_on=_stamp(r.created_at),
            next_step=(
                f"The allowance applies on {_date(use_date)}."
                if use_date
                else "The allowance applies on your next working day."
            ),
        )
    if kind == "use_balance":
        return Summary(
            r.employee,
            "Use Compensation Balance",
            r.id,
            date=_date(r.work_date),
            details=_join(f"Day off from the balance: {shifts}", r.reason),
            reason=r.reason or "",
            requested_on=_stamp(r.created_at),
            next_step="The shifts were taken from your compensation balance for that day.",
        )
    if kind in ("ot_shift", "birthday"):
        what = "OT shift credit" if kind == "ot_shift" else "Birthday credit"
        return Summary(
            r.employee,
            "OT Shift Compensation" if kind == "ot_shift" else "Birthday Compensation",
            r.id,
            date=_date(r.work_date),
            details=_join(f"{what}: {shifts}", r.reason),
            reason=r.reason or "",
            requested_on=_stamp(r.created_at),
            next_step=(
                f"It is given to you on {_date(use_date)} as a paid day off."
                if use_date and kind == "ot_shift"
                else "The shifts are now in your compensation balance."
            ),
        )
    day = "Sunday" if r.work_date.weekday() == 6 else "Holiday"
    return Summary(
        r.employee,
        "Holiday Work Compensation",
        r.id,
        date=_date(r.work_date),
        details=_join(f"{day} work: {float(r.shifts):g} shift", r.reason),
        reason=r.reason or "",
        requested_on=_stamp(r.created_at),
        next_step="The shifts are now in your compensation balance.",
    )


@register("birthday_compensation")
def _birthday_compensation(u) -> Summary:
    """A Birthday Compensation day (2026-11-25): goes out on the same Approved / Rejected templates as every workflow."""
    part = {"full": "Full day", "first_half": "First half", "second_half": "Second half"}.get(u.portion, u.portion)
    return Summary(
        u.employee,
        "Birthday Compensation",
        u.id,
        date=_date(u.use_date),
        details=_join(f"{part} of Birthday Compensation (birthday {_date(u.birthday)})", u.reason),
        reason=u.reason or "",
        requested_on=_stamp(u.created_at),
        next_step="The day is paid in your attendance; no leave balance is used.",
    )


@register("resignation")
def _resignation(r) -> Summary:
    last = f"Last working day: {_date(r.last_working_date)}" if r.last_working_date else ""
    return Summary(
        r.employee,
        "Resignation",
        r.id,
        date=_date(r.last_working_date),
        details=last or "Resignation request",
        reason=r.reason or "",
        requested_on=_stamp(r.created_at),
    )


@register("advance")
def _advance(a) -> Summary:
    kind = dict(a.ADVANCE_TYPES).get(a.advance_type, "Advance")
    return Summary(
        a.employee,
        "Advance",
        a.id,
        date=_date(a.created_at),
        details=_join(kind, f"Rs {float(a.amount):,.2f}", a.purpose),
        reason=a.purpose or "",
        requested_on=_stamp(a.created_at),
    )


@register("request")
def _employee_request(r) -> Summary:
    label = dict(r.REQUEST_TYPES).get(r.request_type, "Request")
    return Summary(
        r.employee,
        label,
        r.id,
        date=_date(r.created_at),
        details=r.subject,
        reason=r.description or "",
        requested_on=_stamp(r.created_at),
    )


# ── the one call every approval workflow makes ─────────────────────────────────


def decision_message(
    module: str, obj, decision: str, *, approver: str = "", role: str = "", comment: str | None = None
):
    """(employee, message type, variables, dedupe key) of the decision message about `module` request `obj`: what
    notify_decision sends on WhatsApp and hands to the phone (push_messages.announce). The automatic rejection of waiting
    requests (request_auto_reject) hands the same message to the phone only. Raises for an unknown module / decision."""
    if decision not in ("approved", "rejected"):
        raise ValueError(f"not a decision: {decision!r}")
    summary = _BUILDERS[module](obj)
    approved = decision == "approved"
    comment = (comment or "").strip()
    details = _join(summary.details, summary.next_step, sep=". ") if approved else summary.details
    # the variables of the Meta template (hrms_approval_approved / _rejected), each on one line: a reason or a
    # comment typed over several lines is joined into one
    params = _flat(
        {
            "employee_name": _name(summary.employee),
            "request_type": summary.request_type,
            "date": summary.date,
            "time": summary.time,
            "details": details,
            "approver": approver_label(approver, role),
            "comment": comment,
            "requested_on": summary.requested_on,
            "reason": summary.reason,
        }
    )
    document_type = "approval_approved" if approved else "approval_rejected"
    return summary.employee, document_type, params, f"approval:{module}:{obj.pk}:{decision}"


def notify_decision(module: str, obj, decision: str, *, approver: str = "", role: str = "", comment: str | None = None):
    """WhatsApp the employee that their `module` request `obj` was approved or rejected.
    Returns the log row (or None when nothing was sent: switched off, not configured, already sent).
    Never raises."""
    try:
        if decision not in ("approved", "rejected"):
            return None
        employee, document_type, params, dedupe_key = decision_message(
            module, obj, decision, approver=approver, role=role, comment=comment
        )
        return whatsapp_service.send_notification(
            employee,
            document_type,
            params,
            dedupe_key=dedupe_key,
            document_ref_id=obj.pk,
            related_module=module,
        )
    except Exception:
        logger.exception("Approval WhatsApp failed for %s %s", module, getattr(obj, "pk", None))
        return None
