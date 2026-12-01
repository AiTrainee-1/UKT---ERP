"""
The employee's own attendance calendar: On-Duty days and every request of a day (owner brief 2026-12-02). Read only.

Two consumers, one set of rules (so the calendar's number can never differ from the day's list):

  * month_marks(emp, first, last)  -> {date: {"onDuty": ..., "requestCount": n}} for the month rows of
                                      attendance_views.employee_history_days (GET /api/attendance/employee/<pk> and the
                                      HOD Employee Monitor): one query per request source, whatever the number of days.
  * day_detail(emp, d)             -> the body of GET /api/employee/attendance/day?date=YYYY-MM-DD
                                      (employee_day_detail_views.py): {date, label, onDuty[], requests[], counts}.

Which requests are tied to a day (`SOURCES`, the same lookups for both):
  leave            LeaveRequest whose start_date..end_date covers the day (every day of a range)
  casual_leave     CasualLeaveRequest.date
  permission       EmployeePermission.date
  missing_punch    MissingPunchRequest.date
  on_duty          OnDutySession by the India day it was made (created_at; an HR attendance edit moves it to its day) -
                   the Requests hub's and the HOD monitor's rule
  compensation     HolidayWorkClaim of every kind (Sunday / holiday work, OT Type 1 / 2, birthday credit, use of the
                   balance, HR's placements) on its work_date AND on its use_date (the day it is placed on), plus
                   BirthdayCompensationUse.use_date
  attendance_edit  AttendanceOverrideRequest.date (HR's attendance edits, withdrawn / replaced ones included)
  outpass          OutpassRequest the employee asked for (source manual), by the India day it was made; the gate pass
                   an On-Duty raises by itself is part of that On-Duty and is not listed (as in the Requests hub)
  resignation      ResignationRequest.last_working_date
Any status (pending, approved / applied, rejected, withdrawn, cancelled, expired). Withdrawn leave / permission / Casual
Leave / compensation claims are deleted rows, so they are never listed. A tea break is not a request (no approval: a QR
scan at the gate) and is not listed; On-Duty punches are listed inside their On-Duty (`onDuty[].punches`), not as rows.

Formats: dates YYYY-MM-DD, times HH:MM, datetimes ISO with the India offset (+05:30). Nothing here writes. No salary.
"""

from __future__ import annotations

import datetime as dt
from collections import defaultdict
from dataclasses import dataclass

from django.db.models import Q

from . import approval_workflow as approval
from .clock import FACTORY_TZ
from .compensation_detail import duration_text, ist_iso
from .models import (
    AttendanceOverrideRequest,
    BirthdayCompensationUse,
    CasualLeaveRequest,
    EmployeePermission,
    HolidayWorkClaim,
    LeaveRequest,
    MissingPunchRequest,
    OnDutySession,
    OutpassRequest,
    ResignationRequest,
)

KIND_LABELS = {
    "leave": "Leave",
    "casual_leave": "Casual Leave",
    "permission": "Permission",
    "missing_punch": "Missing Punch",
    "on_duty": "On-Duty",
    "compensation": "Compensation",
    "attendance_edit": "Attendance Edit",
    "outpass": "Outpass",
    "resignation": "Resignation",
}
STATUS_LABELS = {
    "pending": "Pending",
    "approved": "Approved",
    "applied": "Applied",
    "rejected": "Rejected",
    "withdrawn": "Withdrawn",
    "cancelled": "Cancelled",
    "expired": "Expired",
}
OD_PENDING = (OnDutySession.STATUS_PENDING_HOD, OnDutySession.STATUS_PENDING_HR)
OD_APPROVED = (OnDutySession.STATUS_ACTIVE, OnDutySession.STATUS_COMPLETED)
OD_STATUS_LABELS = {
    OnDutySession.STATUS_PENDING_HOD: "Pending",
    OnDutySession.STATUS_PENDING_HR: "Pending",
    OnDutySession.STATUS_ACTIVE: "Approved",
    OnDutySession.STATUS_COMPLETED: "Completed",
    OnDutySession.STATUS_REJECTED: "Rejected",
}
PUNCH_STATUS_LABELS = {"pending": "Waiting for HR", "approved": "Approved", "rejected": "Rejected"}
# an On-Duty OT punch follows its On-Duty request (pending while the request waits, approved / rejected with it)
OT_PUNCH_STATUS_LABELS = {"pending": "Pending", "approved": "Approved", "rejected": "Rejected"}
PUNCH_COUNT_WORDS = (("approved", "approved"), ("pending", "waiting"), ("rejected", "rejected"))
ROLE_LABELS = {"employee": "Employee", "hr": "HR", "hod": "Department Head", "system": "System"}
STAGE_HOD = "Waiting for your Department Head"
STAGE_HR = "Waiting for HR"
STAGE_EITHER = "Waiting for your Department Head or HR"
JOURNEY_LABEL = "View On-Duty journey"
PORTION_LABELS = {"full": "Full day", "first_half": "First half", "second_half": "Second half"}
# the approval workflow (approval_workflow.py) and the Requests hub kind (hr_requests_views.BY_KEY) of each source
WORKFLOW = {
    "leave": "leave",
    "casual_leave": "casual_leave",
    "permission": "permission",
    "missing_punch": "missing_punch",
    "on_duty": "on_duty",
    "claim": "holiday_work",
    "birthday": "birthday_compensation",
    "attendance_edit": "attendance_correction",
    "outpass": "outpass",
    "resignation": "resignation",
}
WAITING = {
    "missing_punch": ("pending_hod", "pending_hr"),
    "on_duty": OD_PENDING,
    "resignation": ("pending", "dept_approved"),
}


# ─────────────────────────── small helpers ───────────────────────────


def day_label(d: dt.date) -> str:
    """'Sat, 7 Nov 2026'."""
    return f"{d.strftime('%a')}, {d.day} {d.strftime('%b %Y')}"


def _short(d: dt.date) -> str:
    """'7 Nov 2026'."""
    return f"{d.day} {d.strftime('%b %Y')}"


def _hm(value) -> str | None:
    return value.strftime("%H:%M") if value else None


def _local(value: dt.datetime | None) -> dt.datetime | None:
    return value.astimezone(FACTORY_TZ) if value else None


def _window(start: dt.date, end: dt.date) -> tuple[dt.datetime, dt.datetime]:
    """[the first instant of `start`, the first instant after `end`) in India, aware."""
    return (
        dt.datetime.combine(start, dt.time.min, tzinfo=FACTORY_TZ),
        dt.datetime.combine(end + dt.timedelta(days=1), dt.time.min, tzinfo=FACTORY_TZ),
    )


def _text_day(value) -> dt.date | None:
    try:
        return dt.date.fromisoformat(str(value)[:10]) if value else None
    except ValueError:
        return None


def _range_text(a: dt.date, b: dt.date) -> str:
    """'7 Nov', '3-5 Nov', '30 Oct - 2 Nov', '30 Dec 2026 - 2 Jan 2027'."""
    if a == b:
        return f"{a.day} {a.strftime('%b')}"
    if (a.year, a.month) == (b.year, b.month):
        return f"{a.day}-{b.day} {b.strftime('%b')}"
    if a.year == b.year:
        return f"{a.day} {a.strftime('%b')} - {b.day} {b.strftime('%b')}"
    return f"{_short(a)} - {_short(b)}"


def _cap(text: str | None) -> str:
    return (text or "").replace("_", " ").strip().capitalize()


def _name(emp) -> str:
    return f"{emp.first_name} {emp.last_name}".strip()


def _details(*pairs) -> list[dict]:
    """[{label, value}] of the pairs that have a value (a fact that is not there is left out, never invented)."""
    return [{"label": label, "value": str(value)} for label, value in pairs if value not in (None, "")]


# ─────────────────────────── the sources (one query each) ───────────────────────────


@dataclass
class Row:
    """One request tied to at least one day of a span: `source` (the SOURCES key), the row, the days it touches."""

    source: str
    obj: object
    days: tuple[dt.date, ...]


def _clip(days, start: dt.date, end: dt.date) -> tuple[dt.date, ...]:
    return tuple(sorted({d for d in days if d is not None and start <= d <= end}))


def _leave_rows(emp, start, end, full):
    qs = LeaveRequest.objects.filter(employee=emp, start_date__lt=(end + dt.timedelta(days=1)).isoformat()).filter(
        Q(end_date__gte=start.isoformat()) | (Q(end_date="") & Q(start_date__gte=start.isoformat()))
    )
    if not full:
        qs = qs.only("id", "start_date", "end_date")
    for r in qs:
        first = _text_day(r.start_date)
        last = _text_day(r.end_date) or first
        if first is None:
            continue
        cur, days = max(first, start), []
        while cur <= min(last, end):
            days.append(cur)
            cur += dt.timedelta(days=1)
        yield r, days


def _dated_rows(model, field: str):
    def rows(emp, start, end, full):
        qs = model.objects.filter(employee=emp, **{f"{field}__range": (start, end)})
        if not full:
            qs = qs.only("id", field)
        for r in qs:
            yield r, [getattr(r, field)]

    return rows


def _made_on_rows(model, extra: tuple[str, ...] = (), **filters):
    """Rows by the India day they were made (created_at)."""

    def rows(emp, start, end, full):
        lo, hi = _window(start, end)
        qs = model.objects.filter(employee=emp, created_at__gte=lo, created_at__lt=hi, **filters)
        if not full:
            qs = qs.only("id", "created_at", *extra)
        for r in qs:
            yield r, [_local(r.created_at).date()]

    return rows


def _claim_rows(emp, start, end, full):
    qs = HolidayWorkClaim.objects.filter(
        Q(work_date__range=(start, end)) | Q(use_date__range=(start, end)), employee=emp
    )
    if not full:
        qs = qs.only("id", "work_date", "use_date")
    for r in qs:
        yield r, [r.work_date, r.use_date]


SOURCES = {
    "leave": _leave_rows,
    "casual_leave": _dated_rows(CasualLeaveRequest, "date"),
    "permission": _dated_rows(EmployeePermission, "date"),
    "missing_punch": _dated_rows(MissingPunchRequest, "date"),
    # the month marks read the status / destination too (the calendar's On-Duty colour), from this same query
    "on_duty": _made_on_rows(OnDutySession, ("status", "destination")),
    "claim": _claim_rows,
    "birthday": _dated_rows(BirthdayCompensationUse, "use_date"),
    "attendance_edit": _dated_rows(AttendanceOverrideRequest, "date"),
    # an outpass the employee asked for; the gate pass an On-Duty raises by itself is part of that On-Duty (decided with
    # it, not a request of its own: the Requests hub and the outpass approval workflow leave it out the same way)
    "outpass": _made_on_rows(OutpassRequest, source=OutpassRequest.SOURCE_MANUAL),
    "resignation": _dated_rows(ResignationRequest, "last_working_date"),
}


def rows_between(emp, start: dt.date, end: dt.date, *, full: bool = False, on_duty=None) -> list[Row]:
    """Every request of `emp` tied to a day of [start, end] (see the module docstring), one query per source. `full`
    reads every column (the day's list); without it only what the dates need (the month's counts). `on_duty`: the On-Duty
    sessions already read for the span (the day reads them with their punches), so they are not read twice."""
    out: list[Row] = []
    for source, fetch in SOURCES.items():
        if source == "on_duty" and on_duty is not None:
            found = ((s, [_local(s.created_at).date()]) for s in on_duty)
        else:
            found = fetch(emp, start, end, full)
        for obj, days in found:
            clipped = _clip(days, start, end)
            if clipped:
                out.append(Row(source, obj, clipped))
    return out


# ─────────────────────────── the month rows ───────────────────────────


def _on_duty_mark(s) -> dict:
    return {
        "sessionId": s.id,
        "status": s.status,
        "statusLabel": OD_STATUS_LABELS.get(s.status, _cap(s.status)),
        "destination": s.destination,
    }


def month_marks(emp, first: dt.date, last: dt.date) -> dict[dt.date, dict]:
    """{date: {"onDuty": {sessionId, status, statusLabel, destination} | null, "requestCount": n}} for the days of
    [first, last] that have either. `onDuty` = the day's latest On-Duty session that is not rejected (a pending one counts:
    the employee may work from the moment they ask); `requestCount` = every request tied to the day, any status - exactly
    the rows day_detail lists for it. A fixed number of queries (one per source)."""
    marks: dict[dt.date, dict] = defaultdict(lambda: {"onDuty": None, "requestCount": 0})
    latest: dict[dt.date, object] = {}
    for row in rows_between(emp, first, last):
        for d in row.days:
            marks[d]["requestCount"] += 1
        if row.source == "on_duty" and row.obj.status != OnDutySession.STATUS_REJECTED:
            d = row.days[0]
            held = latest.get(d)
            if held is None or (row.obj.created_at, row.obj.id) > (held.created_at, held.id):
                latest[d] = row.obj
    for d, s in latest.items():
        marks[d]["onDuty"] = _on_duty_mark(s)
    return dict(marks)


# ─────────────────────────── approvals: stage, trail, decision ───────────────────────────


def _stage(key: str, obj, configs: dict) -> str | None:
    """Who a waiting request is with, in the employee's words (approval_workflow: the step the request is at)."""
    key = approval.routed_key(key, obj)
    cfg = configs.get(key)
    if cfg is None or not cfg.steps:
        return None
    roles = approval.holding_roles(cfg.steps, approval.approved_roles(approval.trail_of(key, obj)))
    if approval.HOD in roles and approval.HR in roles:
        return STAGE_EITHER
    if approval.HR in roles:
        return STAGE_HR
    if approval.HOD in roles:
        return STAGE_HOD
    return None


def _decisions(key: str, obj) -> list[dict]:
    """The approvals / rejections recorded for a request, oldest first (an older rejected missing punch / On-Duty: its
    per-role stamps, as the Department Head's screens read them - hod_monitor._raw_trail)."""
    from .hod_monitor import _raw_trail
    from .hr_requests_views import BY_KEY

    kind = BY_KEY[WORKFLOW.get(key, key)]
    return [e for e in _raw_trail(kind, obj) if e.get("decision") in ("approved", "rejected")]


def _closing(key: str, obj, status: str, fallback_at=None, fallback_comment=None) -> tuple[str | None, str | None]:
    """(decidedAt, remarks): when a decided request reached its decision, and the latest comment a decision left (the
    request's own columns when the trail has none)."""
    decided = _decisions(key, obj)
    remarks = next((e.get("comment") for e in reversed(decided) if e.get("comment")), None) or fallback_comment or None
    if status == "pending":
        return None, remarks
    at = ist_iso(decided[-1].get("at")) if decided else None
    return at or ist_iso(fallback_at), remarks


def _trail(key: str, obj, emp, status: str, fallback: tuple | None = None) -> list[dict]:
    """[{role, roleLabel, name, action, at, comment}]: the employee's request (action "submitted"), then every approval /
    rejection in order; a request decided before the approval trail existed shows the decision its own columns kept
    (`fallback` = (by, role, at, comment))."""
    out = [
        {
            "role": "employee",
            "roleLabel": ROLE_LABELS["employee"],
            "name": _name(emp),
            "action": "submitted",
            "at": ist_iso(obj.created_at),
            "comment": None,
        }
    ]
    decided = _decisions(key, obj)
    for e in decided:
        role = e.get("role")
        out.append(
            {
                "role": role,
                "roleLabel": ROLE_LABELS.get(role),
                "name": e.get("by"),
                "action": e.get("decision"),
                "at": ist_iso(e.get("at")),
                "comment": e.get("comment") or None,
            }
        )
    if fallback and status in ("approved", "rejected") and not any(e.get("decision") == status for e in decided):
        by, role, at, comment = fallback
        if by or at:
            out.append(
                {
                    "role": role,
                    "roleLabel": ROLE_LABELS.get(role) if role else None,
                    "name": by,
                    "action": status,
                    "at": ist_iso(at),
                    "comment": comment or None,
                }
            )
    return out


def _plain_status(source: str, obj) -> str:
    if obj.status in WAITING.get(source, ("pending",)):
        return "pending"
    if obj.status == "rejected":
        return "rejected"
    if obj.status in ("approved", *OD_APPROVED):
        return "approved"
    return obj.status or "pending"


# ─────────────────────────── the target (notification_targets' shape) ───────────────────────────


def _target(page: str, *, id: int | None = None, day: dt.date | None = None) -> dict | None:
    """{kind, id, date, role, category, label}: the shape (and the pages) notification_targets.target_for gives a
    notification's View button, so the apps open a request the way they open its notification."""
    from .notification_targets import _self

    return _self(page, id=id, day=day)


# ─────────────────────────── one request per source ───────────────────────────


def _request(source: str, kind: str, obj, d: dt.date, *, title: str, details: list[dict], status: str, **extra):
    status_label = extra.pop("statusLabel", None) or STATUS_LABELS.get(status, _cap(status))
    return {
        "key": extra.pop("key", None) or f"{kind}-{obj.id}",
        "kind": kind,
        "kindLabel": extra.pop("kindLabel", None) or KIND_LABELS[kind],
        "id": obj.id,
        "title": title,
        "details": details,
        "status": status,
        "statusLabel": status_label,
        "stage": extra.pop("stage", None) if status == "pending" else None,
        "submittedAt": ist_iso(obj.created_at),
        "decidedAt": extra.pop("decidedAt", None),
        "remarks": extra.pop("remarks", None),
        "compDetail": extra.pop("compDetail", None),
        "target": extra.pop("target", None),
        # additive: the request's own reason text (also among `details`)
        "reason": extra.pop("reason", None),
    }


def _leave(r, d, emp, configs):
    first = _text_day(r.start_date) or d
    last = _text_day(r.end_date) or first
    days = float(r.total_days) if r.total_days is not None else (last - first).days + 1
    if r.is_half_day:
        slot = "afternoon" if r.half_day_slot == "afternoon" else "morning"
        title = f"Half day leave ({slot}), {_range_text(first, last)}"
    else:
        kind = _cap(r.type) or "Leave"
        name = kind if kind.lower().endswith("leave") else f"{kind} leave"
        title = f"{name}, {_range_text(first, last)} ({days:g} day{'' if days == 1 else 's'})"
    status = _plain_status("leave", r)
    decided_at, remarks = _closing("leave", r, status, None, r.hr_comment)
    category = dict(LeaveRequest.REASON_CATEGORY_CHOICES).get(r.reason_category or "")
    dates = _short(first) if first == last else f"{_short(first)} - {_short(last)}"
    return _request(
        "leave",
        "leave",
        r,
        d,
        title=title,
        details=_details(
            ("Dates", dates),
            ("Days", f"{days:g}"),
            ("Leave type", _cap(r.type)),
            ("Reason type", category),
            ("Reason", r.reason),
        ),
        status=status,
        stage=_stage("leave", r, configs),
        decidedAt=decided_at,
        remarks=remarks,
        target=_target("leave", id=r.id, day=d),
        reason=r.reason or None,
    )


def _casual_leave(r, d, emp, configs):
    part = PORTION_LABELS.get(r.portion or "full", "Full day")
    status = _plain_status("casual_leave", r)
    decided_at, remarks = _closing("casual_leave", r, status, r.reviewed_at, r.review_comment)
    return _request(
        "casual_leave",
        "casual_leave",
        r,
        d,
        title=f"Casual Leave, {_range_text(r.date, r.date)} ({part.lower()})",
        details=_details(("Date", _short(r.date)), ("Day part", part), ("Reason", r.reason)),
        status=status,
        stage=_stage("casual_leave", r, configs),
        decidedAt=decided_at,
        remarks=remarks,
        target=_target("casual_leave", id=r.id, day=d),
        reason=r.reason or None,
    )


def _permission(r, d, emp, configs):
    minutes = int(r.duration_minutes or 0)
    start = _hm(r.permission_time)
    end = None
    if r.permission_time and minutes:
        end = (dt.datetime.combine(r.date, r.permission_time) + dt.timedelta(minutes=minutes)).strftime("%H:%M")
    if start and end:
        title = f"Permission {start}-{end} ({duration_text(minutes)})"
    elif start:
        title = f"Permission at {start}"
    else:
        title = "Permission (time not given)"
    type_key = EmployeePermission.normalize_type(r.type)
    type_label = EmployeePermission.TYPE_LABELS.get(type_key) if type_key else (r.type or None)
    status = _plain_status("permission", r)
    decided_at, remarks = _closing("permission", r, status, None, r.hr_comment)
    return _request(
        "permission",
        "permission",
        r,
        d,
        title=title,
        details=_details(
            ("Type", type_label),
            ("Time", f"{start} - {end}" if start and end else start),
            ("Duration", duration_text(minutes) if minutes else None),
            ("Reason", r.reason),
        ),
        status=status,
        stage=_stage("permission", r, configs),
        decidedAt=decided_at,
        remarks=remarks,
        target=_target("permission", id=r.id, day=d),
        reason=r.reason or None,
    )


def _missing_punch(r, d, emp, configs):
    slot = dict(MissingPunchRequest.PUNCH_SLOT_CHOICES).get(r.punch_slot) or (
        "Check-in" if r.punch_type == "IN" else "Check-out"
    )
    status = _plain_status("missing_punch", r)
    decided_at, remarks = _closing(
        "missing_punch",
        r,
        status,
        r.hr_reviewed_at or r.hod_reviewed_at,
        r.hr_review_comment or r.hod_review_comment,
    )
    return _request(
        "missing_punch",
        "missing_punch",
        r,
        d,
        title=f"Missing punch: {r.punch_type} {_hm(r.punch_time) or ''}".strip(),
        details=_details(("Punch", slot), ("Time", _hm(r.punch_time)), ("Date", _short(r.date)), ("Reason", r.reason)),
        status=status,
        stage=_stage("missing_punch", r, configs),
        decidedAt=decided_at,
        remarks=remarks,
        target=_target("missing_punch", id=r.id, day=d),
        reason=r.reason or None,
    )


def _od_fallback(s) -> tuple:
    if s.hr_reviewed_by or s.hr_reviewed_at:
        return (s.hr_reviewed_by, "hr", s.hr_reviewed_at, s.hr_review_comment)
    return (s.hod_reviewed_by, "hod" if s.hod_reviewed_by else None, s.hod_reviewed_at, s.hod_review_comment)


def _od_timings(s) -> dict:
    started = s.started_at or s.created_at
    ended = s.employee_ended_at or s.completed_at
    start_l, end_l = _local(started), _local(ended)
    if start_l and end_l:
        label = f"{_hm(start_l)} - {_hm(end_l)}"
        if end_l.date() > start_l.date():
            label += " (next day)"
    elif start_l:
        label = f"Started {_hm(start_l)}"
    else:
        label = "Not started"
    return {
        # an On-Duty request asks for a destination only, never times
        "requestedFrom": None,
        "requestedTo": None,
        "startedAt": ist_iso(started),
        "endedAt": ist_iso(ended),
        "label": label,
    }


def _od_punches(s, stops: list) -> list[dict]:
    from .hod_monitor import _stop_address

    rows = []
    for v in s.punch_verifications.all():
        instant = dt.datetime.combine(v.punch_date, v.punch_time, tzinfo=FACTORY_TZ)
        rows.append(
            {
                "time": _hm(v.punch_time),
                "type": str(v.punch_type or "").upper(),
                "status": v.status,
                "statusLabel": PUNCH_STATUS_LABELS.get(v.status, _cap(v.status)),
                "place": _stop_address(stops, instant),
                "lat": float(v.latitude),
                "lng": float(v.longitude),
                "photo": bool(v.photo),
                # additive
                "date": v.punch_date.isoformat(),
                "number": v.punch_number,
                "_sort": (v.punch_date, v.punch_time, 0, v.punch_number),
            }
        )
    for p in s.overtime_punches.all():
        instant = dt.datetime.combine(p.punch_date, p.punch_time, tzinfo=FACTORY_TZ)
        rows.append(
            {
                "time": _hm(p.punch_time),
                "type": "OT",
                "status": p.status,
                "statusLabel": OT_PUNCH_STATUS_LABELS.get(p.status, _cap(p.status)),
                "place": _stop_address(stops, instant),
                "lat": float(p.latitude),
                "lng": float(p.longitude),
                "photo": bool(p.photo),
                "date": p.punch_date.isoformat(),
                "number": p.sequence,
                "_sort": (p.punch_date, p.punch_time, 1, p.sequence),
            }
        )
    rows.sort(key=lambda r: r.pop("_sort"))
    return rows


def on_duty_block(s, d: dt.date, emp, track, stops: list, configs: dict) -> dict:
    """One On-Duty session of the day: its request, timings, approval, punches and recorded journey."""
    status = _plain_status("on_duty", s)
    decided_at, remarks = _closing("on_duty", s, status, *(_od_fallback(s)[2:]))
    return {
        "sessionId": s.id,
        "status": s.status,
        "statusLabel": OD_STATUS_LABELS.get(s.status, _cap(s.status)),
        "stage": _stage("on_duty", s, configs) if s.status in OD_PENDING else None,
        # an On-Duty request records one free text, the destination: there is no separate purpose
        "purpose": None,
        "destination": s.destination,
        "timings": _od_timings(s),
        "approval": {
            "trail": _trail("on_duty", s, emp, status, _od_fallback(s)),
            "decidedAt": decided_at,
            "remarks": remarks,
        },
        "punches": _od_punches(s, stops),
        "journey": {
            # the recorded journey (DutyTrack) - the id GET /api/tracking/journeys/<id> and the apps' journey page take
            "id": track.pk if track is not None else None,
            "available": track is not None,
            "points": int(track.points_count or 0) if track is not None else None,
            "distanceKm": round((track.distance_m or 0) / 1000, 2) if track is not None else None,
        },
        "target": {
            "kind": "on_duty",
            "id": s.id,
            "date": d.isoformat(),
            "role": "self",
            "category": None,
            "label": JOURNEY_LABEL,
        },
    }


def _on_duty(s, d, emp, configs, block: dict | None = None):
    status = _plain_status("on_duty", s)
    block = block or {}
    punches = block.get("punches") or []
    counts = defaultdict(int)
    for p in punches:
        counts[p["status"]] += 1
    punch_text = ", ".join(f"{counts[k]} {word}" for k, word in PUNCH_COUNT_WORDS if counts.get(k))
    approval_block = block.get("approval") or {}
    return _request(
        "on_duty",
        "on_duty",
        s,
        d,
        title=f"On-Duty: {s.destination}",
        details=_details(
            ("Destination", s.destination),
            ("Timing", (block.get("timings") or {}).get("label")),
            ("Punches", f"{len(punches)} ({punch_text})" if punches else None),
        ),
        status=status,
        statusLabel=OD_STATUS_LABELS.get(s.status) if status != "pending" else None,
        stage=block.get("stage"),
        decidedAt=approval_block.get("decidedAt"),
        remarks=approval_block.get("remarks"),
        target=_target("on_duty", id=s.id),
    )


def _this_day_claim(c, d: dt.date) -> str | None:
    if c.kind == HolidayWorkClaim.KIND_USE_BALANCE:
        return "Day off on this day" if c.work_date == d else None
    if c.use_date == d:
        return "Allowance applies on this day" if c.kind == HolidayWorkClaim.KIND_OT_ALLOWANCE else "Placed on this day"
    if c.work_date == d:
        return "Birthday on this day" if c.kind == HolidayWorkClaim.KIND_BIRTHDAY else "Earned on this day"
    return None


def _comp_status(detail: dict | None, obj) -> str:
    status = (detail or {}).get("status") or obj.status
    return status if status in STATUS_LABELS else _plain_status("claim", obj)


def _claim(c, d, emp, configs, detail: dict | None):
    from .compensation_claims import KIND_LABELS as CLAIM_LABELS

    status = _comp_status(detail, c)
    if detail:
        title = f"{detail['typeLabel']}, {detail['value']['text']}"
        requested = detail.get("requested") or {}
        details = _details(
            ("This day", _this_day_claim(c, d)),
            ("Earned", (detail.get("earned") or {}).get("label")),
            ("Requested for", requested.get("label")),
            ("Value", detail["value"]["text"]),
            ("Reason", detail.get("reason")),
        )
        decided_at, remarks = detail.get("decidedAt"), detail.get("remarks")
    else:
        title = CLAIM_LABELS.get(c.kind, "Compensation")
        details = _details(("This day", _this_day_claim(c, d)), ("Reason", c.reason))
        decided_at, remarks = _closing("claim", c, status, c.reviewed_at, c.review_comment)
    return _request(
        "claim",
        "compensation",
        c,
        d,
        title=title,
        details=details,
        status=status,
        stage=_stage("holiday_work", c, configs),
        decidedAt=decided_at,
        remarks=remarks,
        compDetail=detail,
        target=_target("compensation", id=c.id, day=d),
        reason=c.reason or None,
    )


def _birthday(u, d, emp, configs, detail: dict | None):
    part = PORTION_LABELS.get(u.portion, _cap(u.portion))
    status = _comp_status(detail, u)
    if detail:
        decided_at, remarks = detail.get("decidedAt"), detail.get("remarks")
    else:
        decided_at, remarks = _closing("birthday", u, status, u.hr_reviewed_at or u.hod_reviewed_at, None)
    return _request(
        "birthday",
        "compensation",
        u,
        d,
        key=f"birthday_compensation-{u.id}",
        title=f"Birthday Compensation, {part.lower()}",
        details=_details(
            ("This day", "Placed on this day"),
            ("Birthday", _short(u.birthday)),
            ("Day part", part),
            ("Value", f"{float(u.days or 0):g} day"),
            ("Reason", u.reason),
        ),
        status=status,
        stage=_stage("birthday_compensation", u, configs),
        decidedAt=decided_at,
        remarks=remarks,
        compDetail=detail,
        target=_target("birthday_compensation", id=u.id, day=d),
        reason=u.reason or None,
    )


def _edit_label(value) -> str:
    from .attendance_edit import STATUS_LABEL

    return STATUS_LABEL.get(str(value or ""), _cap(str(value or "")) or "Not recorded")


def _shifts(value) -> str | None:
    try:
        return f"{float(value):.2f}" if value not in (None, "") else None
    except (TypeError, ValueError):
        return None


def _attendance_edit(r, d, emp, configs):
    from .hr_edit_marks import SUPERSEDED_COMMENT, is_withdrawn

    asked = r.requested_values or {}
    before = r.previous_values or {}
    was, to = _edit_label(before.get("status")), asked.get("typeLabel") or _edit_label(asked.get("status"))
    label = None
    if is_withdrawn(r):
        status, label = "withdrawn", "Withdrawn by HR"
    elif r.status == "rejected" and (r.review_comment or "") == SUPERSEDED_COMMENT:
        status, label = "cancelled", "Replaced by a newer HR edit"
    elif r.status == "approved":
        status = "applied"
    else:
        status = _plain_status("attendance_edit", r)
    decided_at, remarks = _closing("attendance_edit", r, status, r.reviewed_at, r.review_comment)
    if label is not None:
        remarks = None  # the HRMS's own closing note ("Superseded by ..."): the status label says it in plain words
    shifts_from, shifts_to = _shifts(before.get("shiftsEarned")), _shifts(asked.get("shiftsEarned"))
    return _request(
        "attendance_edit",
        "attendance_edit",
        r,
        d,
        title=f"Attendance edit: {was} -> {to}",
        details=_details(
            ("Change", f"{was} -> {to}"),
            ("Shifts", f"{shifts_from or '-'} -> {shifts_to}" if shifts_to else None),
            ("Destination", asked.get("destination") if asked.get("option") == "on_duty" else None),
            ("Raised by", r.requested_by or "HR"),
            ("Reason", r.reason or asked.get("reason")),
        ),
        status=status,
        statusLabel=label,
        stage=_stage("attendance_correction", r, configs),
        decidedAt=decided_at,
        remarks=remarks,
        target=_target("attendance_change", id=r.id, day=d),
        reason=r.reason or asked.get("reason") or None,
    )


def _outpass(r, d, emp, configs):
    status = _plain_status("outpass", r)
    decided_at, remarks = _closing("outpass", r, status, r.approved_at, r.review_comment)
    pass_type = dict(OutpassRequest.PASS_TYPE_CHOICES).get(r.pass_type) if r.pass_type else None
    return _request(
        "outpass",
        "outpass",
        r,
        d,
        title=f"Outpass: {r.destination}",
        details=_details(
            ("Destination", r.destination),
            ("Pass type", pass_type),
            ("Expected back", _hm(_local(r.expected_return_at))),
            ("Went out", _hm(_local(r.exited_at))),
            ("Came back", _hm(_local(r.entered_at))),
            ("Reason", r.reason),
        ),
        status=status,
        stage=_stage("outpass", r, configs),
        decidedAt=decided_at,
        remarks=remarks,
        target=_target("outpass", id=r.id),
        reason=r.reason or None,
    )


def _resignation(r, d, emp, configs):
    status = _plain_status("resignation", r)
    decided_at, remarks = _closing("resignation", r, status, r.approved_at, r.hr_comment)
    return _request(
        "resignation",
        "resignation",
        r,
        d,
        title=f"Resignation, last working day {_short(r.last_working_date)}",
        details=_details(
            ("Last working day", _short(r.last_working_date)), ("Reference", r.ref_no), ("Reason", r.reason)
        ),
        status=status,
        stage=_stage("resignation", r, configs),
        decidedAt=decided_at,
        remarks=remarks,
        target=_target("resignation", id=r.id),
        reason=r.reason or None,
    )


BUILDERS = {
    "leave": _leave,
    "casual_leave": _casual_leave,
    "permission": _permission,
    "missing_punch": _missing_punch,
    "attendance_edit": _attendance_edit,
    "outpass": _outpass,
    "resignation": _resignation,
}


# ─────────────────────────── the day ───────────────────────────


def _sessions_of_day(emp, d: dt.date) -> list:
    lo, hi = _window(d, d)
    return list(
        OnDutySession.objects.filter(employee=emp, created_at__gte=lo, created_at__lt=hi)
        .prefetch_related("punch_verifications", "overtime_punches")
        .order_by("-created_at", "-id")
    )


def day_detail(emp, d: dt.date) -> dict:
    """GET /api/employee/attendance/day (see api-database-reference.md, "Attendance calendar: On-Duty + requests of a
    day"). A fixed number of queries whatever the number of requests: the sources (one each), the day's On-Duty punches
    (2), its journeys and stops (2), the approval pipelines (1) and the compensation details (compensation_detail's own
    fixed batch, only when the day has a compensation request)."""
    from .compensation_detail import details_for
    from .hod_monitor import _tracks_and_stops

    configs = approval.all_configs()
    sessions = _sessions_of_day(emp, d)
    tracks, stops = _tracks_and_stops([s.pk for s in sessions])
    blocks = {s.pk: on_duty_block(s, d, emp, tracks.get(s.pk), stops.get(s.pk, []), configs) for s in sessions}

    rows = rows_between(emp, d, d, full=True, on_duty=sessions)
    for row in rows:
        if row.source in ("claim", "birthday"):
            row.obj.employee = emp  # compensation_detail reads the employee from the row, not again from the database
    claims = [r.obj for r in rows if r.source == "claim"]
    uses = [r.obj for r in rows if r.source == "birthday"]
    by_claim, by_use = details_for(claims, uses) if (claims or uses) else ({}, {})

    requests = []
    for row in rows:
        obj = row.obj
        if row.source == "on_duty":
            item = _on_duty(obj, d, emp, configs, blocks.get(obj.pk))
        elif row.source == "claim":
            item = _claim(obj, d, emp, configs, by_claim.get(obj.pk))
        elif row.source == "birthday":
            item = _birthday(obj, d, emp, configs, by_use.get(obj.pk))
        else:
            item = BUILDERS[row.source](obj, d, emp, configs)
        requests.append((obj.created_at, item))
    requests.sort(
        key=lambda pair: (pair[0] or dt.datetime.min.replace(tzinfo=FACTORY_TZ), pair[1]["key"]), reverse=True
    )
    items = [item for _at, item in requests]

    return {
        "date": d.isoformat(),
        "label": day_label(d),
        "onDuty": [blocks[s.pk] for s in sessions],
        "requests": items,
        "counts": {
            "total": len(items),
            "pending": sum(1 for i in items if i["status"] == "pending"),
            "approved": sum(1 for i in items if i["status"] in ("approved", "applied")),
            "rejected": sum(1 for i in items if i["status"] == "rejected"),
        },
    }
