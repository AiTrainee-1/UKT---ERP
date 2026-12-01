"""
HOD Employee Monitor (owner brief 2026-11-30): a Department Head's READ-ONLY view of the people who report to them, for
the mobile app and the Employee Web App. This module builds the JSON; hod_monitor_views.py has the endpoints, the access
checks and the audit log (api-database-reference.md, "HOD Employee Monitor (2026-11-30)").

Who: exactly hod_scope.managed_employee_ids(m) - the one-HOD-per-employee rule with HR's carve-outs - never the head
themselves. NOT gated by the head's can_approve_* switches: monitoring is not approving, so a head sees everyone they
supervise. Nothing here decides or changes a request.

What it reuses (nothing is worked out twice):
  * attendance  - the employee's own calendar rows (attendance_views.employee_history_days, the per-day JSON of
                  GET /api/attendance/employee/<pk>) from the same engine (compute_month_records / compute_range_records /
                  report_log_day_records), which refreshes the stored day records exactly as those screens do;
  * requests    - the HR Requests hub's per-kind builders (hr_requests_views.BUILDERS: title, dates, details, the
                  decision columns) and the approval trail (approval_workflow / mobile_approvals_views.trail_for);
  * On-Duty     - the session, its geo-punches and its recorded journey (DutyTrack + its stop segments); the route itself
                  is GET /api/manager/monitor/journeys/<id>, the same JSON as GET /api/tracking/journeys/<id>.
"""

from __future__ import annotations

import calendar
from collections import Counter, defaultdict
from datetime import date, datetime, time, timedelta

from django.db.models import Count, Q
from django.utils import timezone

from . import approval_workflow as approval
from .clock import FACTORY_TZ, ist_today
from .date_span import DaySpan
from .day_progress import is_in_progress
from .employee_photo import employee_photo_link
from .models import (
    CasualLeaveRequest,
    DutyTrack,
    DutyTrackSegment,
    Employee,
    EmployeePermission,
    Holiday,
    LeaveRequest,
    OnDutySession,
)

PRODUCTION = Employee.EMPLOYMENT_TYPE_PRODUCTION
STATUSES = ("pending", "approved", "rejected")

# ── labels ────────────────────────────────────────────────────────────────────────────────────────────────────────────

DAY_STATUS_LABELS = {
    "present": "Present",
    "half_shift": "Half Day",
    "absent": "Absent",
    "on_leave": "On Leave",
    "holiday": "Holiday",
    "future": "Upcoming",
}
TODAY_LABELS = {
    "on_duty": "On-Duty",
    "casual_leave": "Casual Leave",
    "on_leave": "On Leave",
    "in_progress": "In progress",
    "present": "Present",
    "half_shift": "Half Day",
    "absent": "Absent",
    "holiday": "Holiday",
    "weekly_off": "Weekly Off",
    "leave_applied": "Leave applied",
    "not_punched": "Not punched yet",
}
ON_DUTY_STATUS_LABELS = {
    OnDutySession.STATUS_PENDING_HOD: "Waiting for Department Head",
    OnDutySession.STATUS_PENDING_HR: "Waiting for HR",
    OnDutySession.STATUS_ACTIVE: "Approved",
    OnDutySession.STATUS_COMPLETED: "Completed",
    OnDutySession.STATUS_REJECTED: "Rejected",
}
REQUEST_STATUS_LABELS = {"pending": "Pending", "approved": "Approved", "rejected": "Rejected"}
CL_PORTION_LABELS = {"full": "Full day", "first_half": "First half", "second_half": "Second half"}

# ── the request categories the monitor lists, and the Requests-hub kinds behind each ──────────────────────────────────

# (category key, label, hub kinds in hr_requests_views.KINDS). Compensation is every claim kind (Sunday / holiday work,
# OT allowance / shift credit, birthday credit, use of the balance), the dates HR placed on the calendar and the Birthday
# Compensation days.
CATEGORIES: tuple[tuple[str, str, tuple[str, ...]], ...] = (
    ("leave", "Leave", ("leave",)),
    ("permission", "Permission", ("permission",)),
    ("compensation", "Compensation", ("holiday_work", "compensation_placement", "birthday_compensation")),
    ("casual_leave", "Casual Leave", ("casual_leave",)),
    ("on_duty", "On-Duty", ("on_duty",)),
    ("missing_punch", "Missing Punch", ("missing_punch",)),
    ("attendance_edit", "Attendance Edit", ("attendance_correction",)),
)
CATEGORY_LABELS = {key: label for key, label, _kinds in CATEGORIES}
CATEGORY_OF_KIND = {kind: key for key, _label, kinds in CATEGORIES for kind in kinds}
# a request key may name its category instead of its hub kind ("attendance_edit-5", "compensation-9")
KEY_ALIASES = {"attendance_edit": "attendance_correction", "compensation": "holiday_work"}
# the stored statuses that mean "finally approved" (anything else that is neither waiting nor rejected is not listed)
APPROVED_STATUSES = {"on_duty": (OnDutySession.STATUS_ACTIVE, OnDutySession.STATUS_COMPLETED)}
# the mobile Approvals categories whose trail_for() also reads the decision stamps of older rejected requests
TRAIL_CATEGORY = {
    "leave": "leave",
    "permission": "permission",
    "casual_leave": "casual_leave",
    "attendance_correction": "attendance",
    "missing_punch": "missing_punch",
    "on_duty": "on_duty",
    "holiday_work": "holiday_work",
    "birthday_compensation": "birthday_compensation",
}
# request JSON `extra` keys that only mean something on the HR portal
HR_ONLY_EXTRA = ("openPath", "decisionPath")
# approval_workflow.progress keys about who may decide now (left out: the monitor never decides)
APPROVAL_ACTION_KEYS = ("canAct", "canReject", "hrTurn", "hrPermitted")


# ── small helpers ─────────────────────────────────────────────────────────────────────────────────────────────────────


def _iso(value) -> str | None:
    if value is None:
        return None
    return value.isoformat() if hasattr(value, "isoformat") else str(value)


def _hhmm(value) -> str | None:
    return value.strftime("%H:%M") if value else None


def _local(value: datetime | None) -> datetime | None:
    return timezone.localtime(value, FACTORY_TZ) if value else None


def _name(emp) -> str:
    return f"{emp.first_name} {emp.last_name}".strip()


def month_last_day(first: date) -> date:
    return first.replace(day=calendar.monthrange(first.year, first.month)[1])


def _shift_month(first: date, delta: int) -> date:
    n = first.year * 12 + first.month - 1 + delta
    return date(n // 12, n % 12 + 1, 1)


def month_block(first: date) -> dict:
    """{key "YYYY-MM", label "November 2026", prev, next}: `next` is null from the current month on (there is nothing to
    monitor ahead of today)."""
    current = ist_today().replace(day=1)
    return {
        "key": first.strftime("%Y-%m"),
        "label": first.strftime("%B %Y"),
        "prev": _shift_month(first, -1).strftime("%Y-%m"),
        "next": _shift_month(first, 1).strftime("%Y-%m") if first < current else None,
    }


def _month_bounds(first: date) -> tuple[datetime, datetime]:
    """[first instant of the month, first instant of the next month) in India, aware."""
    return (
        datetime.combine(first, time.min, tzinfo=FACTORY_TZ),
        datetime.combine(_shift_month(first, 1), time.min, tzinfo=FACTORY_TZ),
    )


def _roles_text(roles) -> str | None:
    """['hod'] -> 'Department Head', ['hod', 'hr'] -> 'Department Head or HR', [] -> None."""
    names = [approval.ROLE_LONG.get(r, str(r).upper()) for r in roles or ()]
    return " or ".join(names) or None


def _day_text(value) -> str:
    """'2026-11-03' / date -> 'Tue, 03 Nov 2026'."""
    d = value if isinstance(value, date) else date.fromisoformat(str(value)[:10])
    return d.strftime("%a, %d %b %Y")


def _dates_text(requested: dict | None, fallback, *, with_note: bool = True) -> str:
    """The date(s) a request is for, as one line: 'Tue, 03 Nov 2026', '03 Nov - 05 Nov 2026 · 3 days'. `with_note=False`
    leaves the note out (an On-Duty request's note is its whole destination text, which `details` shows)."""
    if not requested or not requested.get("from"):
        return _day_text(fallback) if fallback else ""
    start = date.fromisoformat(str(requested["from"])[:10])
    if requested.get("precision") == "month":
        text = start.strftime("%B %Y")
    elif requested.get("to"):
        end = date.fromisoformat(str(requested["to"])[:10])
        head = start.strftime("%d %b") if start.year == end.year else start.strftime("%d %b %Y")
        text = f"{head} - {end.strftime('%d %b %Y')}"
    else:
        text = _day_text(start)
    note = " ".join(str(requested.get("note") or "").split()) if with_note else ""
    return f"{text} · {note}" if note else text


# ── the employee row (list + the head of every employee page) ─────────────────────────────────────────────────────────


def employee_json(emp, photos: dict | None, today: dict | None, pending: int) -> dict:
    """One employee as the list shows them. `photoUrl` is a signed thumbnail link (employee_photo.py) or null, never the
    stored base64 picture."""
    return {
        "id": emp.id,
        "code": emp.employee_code,
        "name": _name(emp),
        "designation": emp.designation.title if emp.designation_id and emp.designation else None,
        "department": emp.department.name if emp.department_id and emp.department else None,
        "branch": emp.branch.name if emp.branch_id and emp.branch else None,
        "employmentType": emp.employment_type,
        "photoUrl": employee_photo_link(emp, photos),
        "today": today,
        "pendingRequests": pending,
    }


def _today_json(rec, day_kind: str | None, leave, cl, od) -> dict:
    """The small "today" chip of one employee (see TODAY_LABELS for the statuses, first match wins): an approved On-Duty,
    an approved full-day Casual Leave, approved leave; then the punches (In progress while today's shift runs, else the
    engine's Present / Half Day / Absent); then a holiday / weekly off; a leave request still waiting; else Not punched
    yet."""
    from .payroll_calendar import ON_DUTY_APPROVED_STATES

    punches = int(getattr(rec, "total_punches", 0) or 0) if rec is not None else 0
    first = getattr(rec, "first_punch", None) if rec is not None else None
    in_progress = rec is not None and is_in_progress(getattr(rec, "provisional_until", None))
    if od is not None and od.get("state") in ON_DUTY_APPROVED_STATES:
        status = "on_duty"
    elif cl is not None and cl.status == "approved" and (cl.portion or "full") == "full":
        status = "casual_leave"
    elif rec is not None and rec.status == "on_leave":
        status = "on_leave"
    elif punches or first:
        status = "in_progress" if in_progress else (rec.status if rec.status in TODAY_LABELS else "present")
    elif day_kind == "holiday" or (rec is not None and rec.status == "holiday"):
        status = "holiday"
    elif day_kind == "weekly_off":
        status = "weekly_off"
    elif (leave is not None and leave.status == "pending") or (cl is not None and cl.status == "pending"):
        status = "leave_applied"
    else:
        status = "not_punched"
    return {
        "status": status,
        "label": TODAY_LABELS[status],
        "firstPunch": _hhmm(first),
        "lastPunch": _hhmm(getattr(rec, "last_punch", None)) if punches > 1 else None,
        "inProgress": bool(in_progress),
        "isLate": bool(getattr(rec, "is_late", False)) if rec is not None else False,
    }


def today_statuses(employees: list, d: date | None = None) -> dict[int, dict]:
    """{employee id: today chip} for the whole list in a fixed handful of queries: the engine's verdict of the day for
    every employee (attendance_views.report_log_day_records, once for staff and once for production - the same call the
    Report Log and Attendance Notify make), the leave / Casual Leave / On-Duty facts of the day and the day's holiday."""
    from .attendance_final import day_kind_json
    from .attendance_views import _day_leave_facts, report_log_day_records
    from .models import PayrollSettings

    d = d or ist_today()
    if not employees:
        return {}
    settings = PayrollSettings.get()
    records: dict = {}
    staff = [e for e in employees if e.employment_type != PRODUCTION]
    production = [e for e in employees if e.employment_type == PRODUCTION]
    if staff:
        records.update(report_log_day_records(staff, d, settings, Employee.EMPLOYMENT_TYPE_STAFF)[0])
    if production:
        records.update(report_log_day_records(production, d, settings, PRODUCTION)[0])
    leave_by, cl_by, od_by = _day_leave_facts(d, [e.id for e in employees])
    holidays: dict = {}
    for h in Holiday.objects.filter(date=d).order_by("id"):
        holidays.setdefault(h.date, (h.name, h.holiday_type))
    return {
        e.id: _today_json(
            records.get(e.id),
            day_kind_json(e, d, holidays, {})["dayKind"],
            leave_by.get(e.id),
            cl_by.get(e.id),
            od_by.get(e.id),
        )
        for e in employees
    }


def _hub_kind(key: str):
    from .hr_requests_views import BY_KEY

    return BY_KEY[key]


def _listed_statuses(kind) -> tuple[str, ...]:
    return (*kind.waiting, *APPROVED_STATUSES.get(kind.key, ("approved",)), *kind.rejected)


def pending_counts(employee_ids) -> dict[int, int]:
    """{employee id: requests still waiting for a decision (anyone's), any date} over the seven categories, one grouped
    query per kind."""
    from .hr_requests_views import _model

    ids = list(employee_ids)
    counts: Counter = Counter()
    if not ids:
        return {}
    for _key, _label, kinds in CATEGORIES:
        for key in kinds:
            kind = _hub_kind(key)
            rows = (
                _model(kind)
                .objects.filter(employee_id__in=ids, status__in=kind.waiting, **kind.extra_filter)
                .values("employee_id")
                .annotate(n=Count("id"))
            )
            for row in rows:
                counts[row["employee_id"]] += row["n"]
    return dict(counts)


# ── attendance: the month calendar ────────────────────────────────────────────────────────────────────────────────────


def _month_flags(emp, first: date, last: date) -> dict[date, set[str]]:
    """{date: {"on_duty", "leave", "cl", "permission", "compensation"}}: the days of the month that have such a request
    approved or still waiting (rejected / withdrawn ones are left out), for the calendar's markers."""
    from .models import BirthdayCompensationUse, HolidayWorkClaim

    flags: dict[date, set[str]] = defaultdict(set)
    open_statuses = ("approved", "pending")
    start, end = _month_bounds(first)
    for created in (
        OnDutySession.objects.filter(employee=emp, created_at__gte=start, created_at__lt=end)
        .exclude(status=OnDutySession.STATUS_REJECTED)
        .values_list("created_at", flat=True)
    ):
        flags[_local(created).date()].add("on_duty")
    for s, e in LeaveRequest.objects.filter(
        employee=emp, status__in=open_statuses, start_date__lte=last.isoformat(), end_date__gte=first.isoformat()
    ).values_list("start_date", "end_date"):
        try:
            cur = max(first, date.fromisoformat(str(s)[:10]))
            stop = min(last, date.fromisoformat(str(e or s)[:10]))
        except ValueError:
            continue
        while cur <= stop:
            flags[cur].add("leave")
            cur += timedelta(days=1)
    for d in CasualLeaveRequest.objects.filter(
        employee=emp, status__in=open_statuses, date__range=(first, last)
    ).values_list("date", flat=True):
        flags[d].add("cl")
    for d in EmployeePermission.objects.filter(
        employee=emp, status__in=open_statuses, date__range=(first, last)
    ).values_list("date", flat=True):
        flags[d].add("permission")
    for work, use in HolidayWorkClaim.objects.filter(
        Q(work_date__range=(first, last)) | Q(use_date__range=(first, last)), employee=emp, status__in=open_statuses
    ).values_list("work_date", "use_date"):
        for d in (work, use):
            if d is not None and first <= d <= last:
                flags[d].add("compensation")
    for d in BirthdayCompensationUse.objects.filter(
        employee=emp, status__in=open_statuses, withdrawn_at__isnull=True, use_date__range=(first, last)
    ).values_list("use_date", flat=True):
        flags[d].add("compensation")
    return flags


def month_attendance(emp, first: date) -> dict:
    """{summary, days, breakdown}: `days` are the employee's own calendar rows (GET /api/attendance/employee/<pk>, the
    same function builds both) plus the hasOnDuty / hasLeave / hasCl / hasPermission / hasCompensation markers;
    `breakdown` is that endpoint's Working Days Breakdown, from the same day records."""
    from .attendance_breakdown import working_days_breakdown
    from .attendance_final import compute_month_records, month_summary_from_records
    from .attendance_views import employee_history_days

    last = month_last_day(first)
    records = {r.date: r for r in compute_month_records(emp, first.year, first.month)}
    days = employee_history_days(emp, first.year, first.month, records)
    flags = _month_flags(emp, first, last)
    for day in days:
        f = flags.get(date.fromisoformat(day["date"]), set())
        day["hasOnDuty"] = "on_duty" in f
        day["hasLeave"] = "leave" in f or day.get("status") == "on_leave" or bool(day.get("isHalfDayLeave"))
        day["hasCl"] = "cl" in f or bool(day.get("isCasualLeave"))
        day["hasPermission"] = "permission" in f or any(
            day.get(k) for k in ("morningPermissionApplied", "eveningPermissionApplied", "middlePermissionToday")
        )
        day["hasCompensation"] = (
            "compensation" in f or bool(day.get("compensationKind")) or bool(day.get("isCompensationDay"))
        )

    summary = month_summary_from_records(list(records.values()))
    final = [r for r in records.values() if not is_in_progress(getattr(r, "provisional_until", None))]
    return {
        "summary": {
            "present": summary["present"],
            "halfDay": summary["halfShift"],
            "absent": summary["absent"],
            "onLeave": summary["onLeave"],
            "holidays": summary["holidays"],
            "late": summary["late"],
            "earlyOut": sum(1 for r in final if r.early_leave or getattr(r, "penalty_early_out", False)),
            "permissions": EmployeePermission.objects.filter(
                employee=emp, status="approved", date__range=(first, last)
            ).count(),
            "shifts": float(summary["totalShifts"]),
            # additive
            "workingDays": summary["workingDays"],
            "inProgressDays": summary["inProgressDays"],
        },
        "days": days,
        # additive: the Working Days Breakdown the employee's own calendar sends (attendance_breakdown.py)
        "breakdown": working_days_breakdown(emp, first.year, first.month, list(records.values()), today=ist_today()),
    }


# ── attendance: every fact of one day ─────────────────────────────────────────────────────────────────────────────────


def _split_reason(text: str | None) -> tuple[str | None, str | None]:
    """The engine keeps one late_reason for the day ('; '-joined notes): (the arrival / late part, the early-out part)."""
    late, early = [], []
    for part in [p.strip() for p in (text or "").split(";") if p.strip()]:
        low = part.lower()
        (early if ("early-out" in low or "early out" in low or "left early" in low) else late).append(part)
    return ("; ".join(late) or None), ("; ".join(early) or None)


def _shift_and_timing(emp, d: date, rec) -> tuple[dict | None, dict]:
    """(the shift of the day {name, start, end, graceMinutes}, the late timing of attendance_views._late_timing). A
    production day the shift-table rules judge uses the group it was judged against."""
    from . import production_shift_rules as psr
    from .attendance_views import _late_timing, _production_late_timing
    from .models import ProductionShiftConfig
    from .shift_engine import _get_shift_for_date

    empty = {
        "shiftStart": None,
        "graceMinutes": None,
        "lateDeadline": None,
        "minutesAfterStart": None,
        "minutesLate": None,
    }
    if emp.employment_type == PRODUCTION:
        ruleset = psr.rules_for_day(ProductionShiftConfig.get(), d)
        if ruleset is not None:
            first = getattr(rec, "first_punch", None) if rec is not None else None
            if first is not None:
                group = psr.judge_day(ruleset, d, first, rec.last_punch, emp.id).group
            else:
                group = ruleset.special_group_for(emp.id, d)
            shift = None
            if group is not None:
                shift = {
                    "name": group.label,
                    "start": psr.hhmm(group.start_s),
                    "end": psr.hhmm(group.main_out_s % 86400) if group.main_out_s is not None else None,
                    "graceMinutes": ruleset.grace_minutes,
                }
            return shift, (_production_late_timing(rec, ruleset, d, emp.id) if rec is not None else empty)
    template = _get_shift_for_date(emp, d)
    if template is None:
        return None, empty
    shift = {
        "name": template.name,
        "start": _hhmm(template.start_time),
        "end": _hhmm(template.end_time),
        "graceMinutes": template.grace_period_minutes,
    }
    return shift, (_late_timing(rec, template) if rec is not None else empty)


def _stop_address(stops: list, instant: datetime | None) -> str | None:
    """The address of the stop (DutyTrackSegment kind=stop) the employee was at at `instant`, if it was geocoded."""
    if instant is None:
        return None
    for seg in stops:
        if seg.started_at <= instant <= seg.ended_at and seg.address:
            return seg.address
    return None


def _punch_locations(emp, d: date, stops_by_session: dict) -> dict:
    """{(date iso, "HH:MM:SS"): location} for the On-Duty punches (and On-Duty overtime punches) around day `d`: the GPS
    they were captured with, and the address of the stop they were made at when the route was geocoded."""
    from .models import OnDutyOvertimePunch, OnDutyPunchVerification

    out: dict = {}
    window = (d - timedelta(days=1), d + timedelta(days=1))
    rows = list(
        OnDutyPunchVerification.objects.filter(employee=emp, punch_date__range=window).only(
            "session_id", "punch_date", "punch_time", "latitude", "longitude", "accuracy_m", "created_at"
        )
    ) + list(
        OnDutyOvertimePunch.objects.filter(employee=emp, punch_date__range=window).only(
            "session_id", "punch_date", "punch_time", "latitude", "longitude", "accuracy_m", "created_at"
        )
    )
    for v in sorted(rows, key=lambda r: r.created_at or timezone.now()):
        instant = datetime.combine(v.punch_date, v.punch_time, tzinfo=FACTORY_TZ)
        out[(v.punch_date.isoformat(), v.punch_time.strftime("%H:%M:%S"))] = {
            "lat": float(v.latitude),
            "lng": float(v.longitude),
            "address": _stop_address(stops_by_session.get(v.session_id, []), instant),
            "accuracyM": v.accuracy_m,
        }
    return out


def _office_location(emp) -> dict | None:
    """An Office Geo Punch is only accepted inside the branch's geofence and its own GPS is not kept: the branch's office
    area stands for it (approximate: true)."""
    branch = emp.branch if emp.branch_id else None
    if branch is None or branch.geofence_lat is None or branch.geofence_lng is None:
        return None
    return {
        "lat": float(branch.geofence_lat),
        "lng": float(branch.geofence_lng),
        "address": f"Within the {branch.name} office area",
        "approximate": True,
    }


def _day_punches(emp, row: dict, d: date, stops_by_session: dict) -> list[dict]:
    """The day sheet's punches: every punch of the calendar row (`allPunches`: biometric, Office Geo Punch, On-Duty
    (also the ones still waiting for HR or turned down), Missing Punch, HR entries, On-Duty overtime), with where it was
    made when that is known."""
    locations = _punch_locations(emp, d, stops_by_session) if row.get("allPunches") else {}
    office = None
    out = []
    for p in row.get("allPunches") or ():
        source = p.get("source") or ""
        location = None
        if p.get("kind") in ("on_duty", "ot"):
            location = locations.get((p.get("date") or d.isoformat(), p.get("time")))
        elif source.startswith("geo"):
            office = office or _office_location(emp)
            location = office
        item = {
            "time": p.get("time"),
            "type": str(p.get("type") or "").lower(),
            "source": source,
            "sourceLabel": p.get("sourceLabel"),
            "location": location,
            # additive
            "kind": p.get("kind"),
            "counted": p.get("counted", True),
            "date": p.get("date"),
        }
        for extra in ("nextDay", "note", "verification"):
            if extra in p:
                item[extra] = p[extra]
        out.append(item)
    return out


def _permission_rows(emp, d: date) -> list[dict]:
    from .leave_views import _permission_json
    from .models import PayrollSettings

    settings = PayrollSettings.get()
    out = []
    for p in (
        EmployeePermission.objects.filter(employee=emp, date=d)
        .select_related("employee__department", "employee__designation", "employee__branch")
        .defer("employee__photo_url")
        .order_by("permission_time", "id")
    ):
        data = _permission_json(p, settings=settings)
        to = None
        if p.permission_time and p.duration_minutes:
            to = (datetime.combine(d, p.permission_time) + timedelta(minutes=p.duration_minutes)).strftime("%H:%M")
        out.append(
            {
                "type": data["typeKey"] or data["type"],
                "typeLabel": data["typeLabel"] or data["type"],
                "status": p.status,
                "from": data["permissionTime"],
                "to": to,
                "reason": p.reason,
                # additive
                "id": p.id,
                "statusLabel": data["statusLabel"],
                "capStatus": data["capStatus"] if p.status == "approved" else None,
                "durationMinutes": p.duration_minutes,
            }
        )
    return out


def _compensation_of(row: dict) -> dict | None:
    from .attendance_notify_report import COMPENSATION_LABELS

    kind = row.get("compensationKind")
    if kind:
        return {
            "kind": kind,
            "label": COMPENSATION_LABELS.get(kind, kind.replace("_", " ").capitalize()),
            "note": row.get("compensationNote"),
            "minutes": int(row.get("compensationMinutes") or 0),
        }
    if row.get("isCompensationDay"):
        return {
            "kind": "compensation_day",
            "label": "Company compensation day",
            "note": "Late / permission detection was off on this day (a compensation day the company announced).",
            "minutes": 0,
        }
    return None


def _leave_rows(emp, d: date) -> list[dict]:
    rank = {"approved": 0, "pending": 1, "rejected": 2}
    rows = list(
        LeaveRequest.objects.filter(employee=emp, start_date__lte=d.isoformat(), end_date__gte=d.isoformat()).order_by(
            "-created_at", "-id"
        )
    )
    rows.sort(key=lambda r: rank.get(r.status, 3))
    return [
        {
            "type": r.type,
            "status": r.status,
            "halfDay": bool(r.is_half_day),
            "slot": r.half_day_slot if r.is_half_day else None,
            "reason": r.reason,
            # additive
            "id": r.id,
            "from": str(r.start_date)[:10],
            "to": str(r.end_date or r.start_date)[:10],
        }
        for r in rows
    ]


def _casual_rows(emp, d: date) -> list[dict]:
    return [
        {
            "portion": r.portion,
            "status": r.status,
            "reason": r.reason,
            # additive
            "id": r.id,
            "portionLabel": CL_PORTION_LABELS.get(r.portion, r.portion),
        }
        for r in CasualLeaveRequest.objects.filter(employee=emp, date=d).order_by("-created_at", "-id")
    ]


def _day_notes(row: dict, rec) -> list[str]:
    notes = []
    if row.get("holidayName"):
        notes.append(f"Holiday: {row['holidayName']}")
    elif row.get("dayKind") == "weekly_off":
        notes.append("Weekly off")
    if row.get("inProgress"):
        over = row.get("provisionalUntil")
        when = f" after {over[11:16]}" if over else ""
        notes.append(f"Today's shift is still running - the day is judged{when}.")
    if rec is not None and getattr(rec, "source", "") == "manual":
        text = "HR set this day by hand"
        if rec.override_by:
            text += f" ({rec.override_by})"
        if rec.override_note:
            text += f": {rec.override_note}"
        notes.append(text)
    if row.get("notes"):
        notes.append(f"HR note: {row['notes']}")
    edit = row.get("hrEdit")
    if edit:
        notes.append(f"HR edit: {edit['from']['label']} -> {edit['to']['label']}. {edit['stageLabel']}")
    if row.get("status") == "future":
        notes.append("This day is still to come.")
    return notes


def _status_label(row: dict) -> str:
    if row.get("inProgress"):
        return "In progress"
    status = row.get("status")
    punched = bool(row.get("allPunches"))
    if not punched and status in ("absent", "holiday"):
        if row.get("dayKind") == "holiday":
            return f"Holiday ({row['holidayName']})" if row.get("holidayName") else "Holiday"
        if row.get("dayKind") == "weekly_off":
            return "Weekly Off"
    if row.get("isCasualLeave"):
        portion = row.get("casualLeavePortion")
        return "Casual Leave" if portion in (None, "full") else f"Casual Leave ({CL_PORTION_LABELS[portion].lower()})"
    return DAY_STATUS_LABELS.get(status, str(status or "").replace("_", " ").capitalize())


def day_detail(emp, d: date) -> dict:
    """Every attendance fact of one day (see the /day contract in hod_monitor_views.py). The verdict is the engine's
    (compute_range_records for that day, as the calendar's compute_month_records works it) and `calendarDay` is the
    exact calendar row of that date."""
    from .attendance_final import compute_range_records
    from .attendance_views import employee_history_days

    records = {r.date: r for r in compute_range_records(emp, d, d)} if d <= ist_today() else {}
    row = employee_history_days(emp, d.year, d.month, records, only_day=d)[0]
    rec = records.get(d)
    sessions = _sessions_of_day(emp, d)
    tracks, stops = _tracks_and_stops([s.pk for s in sessions] + _sessions_near(emp, d))
    shift, timing = _shift_and_timing(emp, d, rec)
    late_reason, early_reason = _split_reason(row.get("lateReason"))
    is_late = bool(row.get("isLate"))
    is_early = bool(row.get("isEarlyOut") or row.get("isPenaltyEarlyOut"))
    return {
        "date": d.isoformat(),
        "dayKind": row.get("dayKind"),
        "status": row.get("status"),
        "statusLabel": _status_label(row),
        "shiftsEarned": row.get("shiftsEarned"),
        "shift": shift,
        "punches": _day_punches(emp, row, d, stops),
        "late": {
            "isLate": is_late,
            "minutes": (timing.get("minutesLate") if is_late else 0),
            "reason": late_reason if is_late or late_reason else None,
        },
        "earlyOut": {
            "isEarly": is_early,
            "minutes": int(row.get("earlyOutMinutes") or 0) if is_early else 0,
            "reason": early_reason,
            # the part of a shift a Penalty Early Out took off the day (0 = none)
            "penalty": float(row.get("penaltyDeduction") or 0),
            "isPenalty": bool(row.get("isPenaltyEarlyOut")),
        },
        "permissions": _permission_rows(emp, d),
        "compensation": _compensation_of(row),
        "leave": _leave_rows(emp, d),
        "casualLeave": _casual_rows(emp, d),
        "onDuty": [_on_duty_item(s, tracks.get(s.pk), stops.get(s.pk, [])) for s in sessions],
        "notes": _day_notes(row, rec),
        # additive
        "inProgress": bool(row.get("inProgress")),
        "holidayName": row.get("holidayName"),
        "firstPunch": row.get("firstPunch"),
        "lastPunch": row.get("lastPunch"),
        "arrivalZone": row.get("arrivalZone"),
        "hrEdit": row.get("hrEdit"),
        "calendarDay": row,
    }


# ── On-Duty ───────────────────────────────────────────────────────────────────────────────────────────────────────────


def _on_duty_qs(emp):
    return (
        OnDutySession.objects.filter(employee=emp)
        .select_related("branch")
        .prefetch_related("punch_verifications", "overtime_punches")
    )


def _sessions_of_day(emp, d: date) -> list:
    start = datetime.combine(d, time.min, tzinfo=FACTORY_TZ)
    return list(
        _on_duty_qs(emp).filter(created_at__gte=start, created_at__lt=start + timedelta(days=1)).order_by("created_at")
    )


def _sessions_near(emp, d: date) -> list[int]:
    """The sessions whose punches may sit on day `d` (the day before too: a session never runs past its day, but a
    production night's closing punch can be listed on the shift day)."""
    start = datetime.combine(d - timedelta(days=1), time.min, tzinfo=FACTORY_TZ)
    return list(
        OnDutySession.objects.filter(
            employee=emp, created_at__gte=start, created_at__lt=start + timedelta(days=3)
        ).values_list("pk", flat=True)
    )


def _tracks_and_stops(session_ids) -> tuple[dict, dict]:
    """({session id: DutyTrack}, {session id: [stop segments, oldest first]}) in two queries."""
    ids = list(set(session_ids))
    if not ids:
        return {}, {}
    tracks = {t.session_id: t for t in DutyTrack.objects.filter(session_id__in=ids)}
    by_track = {t.pk: sid for sid, t in tracks.items()}
    stops: dict = defaultdict(list)
    for seg in DutyTrackSegment.objects.filter(track_id__in=list(by_track), kind=DutyTrackSegment.KIND_STOP).order_by(
        "track_id", "seq_no"
    ):
        stops[by_track[seg.track_id]].append(seg)
    return tracks, stops


def _session_end(s) -> datetime | None:
    return s.employee_ended_at or s.completed_at


def _on_duty_item(s, track, stops: list) -> dict:
    """One On-Duty day. `from` is when the employee started it (they may work from the moment they send the request),
    `to` when they ended it (Done, or the automatic end), null while it is still running. `purpose` is null: an On-Duty
    request records one free-text field, the destination, sent as `place`."""
    started = _local(s.created_at)
    ended = _local(_session_end(s))
    punches = []
    for v in sorted(s.punch_verifications.all(), key=lambda v: (v.punch_number, v.created_at or s.created_at, v.id)):
        instant = datetime.combine(v.punch_date, v.punch_time, tzinfo=FACTORY_TZ)
        punches.append(
            {
                "time": v.punch_time.strftime("%H:%M:%S"),
                "type": str(v.punch_type or "").lower(),
                "location": {
                    "lat": float(v.latitude),
                    "lng": float(v.longitude),
                    "address": _stop_address(stops, instant),
                },
                # additive
                "date": v.punch_date.isoformat(),
                "punchNumber": v.punch_number,
                "status": v.status,
                "isMocked": v.is_mocked,
                "accuracyM": v.accuracy_m,
                "hasPhoto": bool(v.photo),
            }
        )
    for p in sorted(s.overtime_punches.all(), key=lambda p: p.sequence):
        if p.status == "rejected":
            continue
        instant = datetime.combine(p.punch_date, p.punch_time, tzinfo=FACTORY_TZ)
        punches.append(
            {
                "time": p.punch_time.strftime("%H:%M:%S"),
                "type": "ot",
                "location": {
                    "lat": float(p.latitude),
                    "lng": float(p.longitude),
                    "address": _stop_address(stops, instant),
                },
                "date": p.punch_date.isoformat(),
                "punchNumber": p.sequence,
                "status": p.status,
                "isMocked": p.is_mocked,
                "accuracyM": p.accuracy_m,
                "hasPhoto": bool(p.photo),
            }
        )
    places = []
    for i, seg in enumerate(stops, start=1):
        if seg.center_lat is None or seg.center_lng is None:
            continue
        places.append(
            {
                "name": seg.address or None,
                "lat": float(seg.center_lat),
                "lng": float(seg.center_lng),
                "arrivedAt": _hhmm(_local(seg.started_at)),
                "leftAt": _hhmm(_local(seg.ended_at)),
                # additive
                "label": seg.address or f"Stop {i}",
                "durationMinutes": int((seg.duration_s or 0) // 60),
                "estimated": bool(seg.estimated),
            }
        )
    waiting = []
    if s.status in (OnDutySession.STATUS_PENDING_HOD, OnDutySession.STATUS_PENDING_HR):
        waiting = approval.progress("on_duty", s).get("waitingFor") or []
    return {
        "id": s.id,
        "date": started.date().isoformat() if started else None,
        "status": s.status,
        "statusLabel": ON_DUTY_STATUS_LABELS.get(s.status, s.status),
        "requestedAt": _iso(s.created_at),
        "purpose": None,
        "place": s.destination,
        "from": _hhmm(started),
        "to": _hhmm(ended),
        "durationMinutes": int((ended - started).total_seconds() // 60) if started and ended else None,
        "punches": punches,
        "places": places,
        "journeyId": track.pk if track is not None else None,
        "distanceKm": round((track.distance_m or 0) / 1000, 2) if track is not None else None,
        # additive
        "requestKey": f"on_duty-{s.id}",
        "stage": _roles_text(waiting),
        "branch": s.branch.name if s.branch_id and s.branch else None,
        "endedAt": _iso(_session_end(s)),
        "completionReason": s.completion_reason,
        "journeyStatus": track.status if track is not None else None,
    }


def on_duty_items(emp, first: date) -> list[dict]:
    """The employee's On-Duty days of the month (the requests SENT in it, India time - the day an On-Duty is for), newest
    first."""
    start, end = _month_bounds(first)
    sessions = list(_on_duty_qs(emp).filter(created_at__gte=start, created_at__lt=end).order_by("-created_at", "-id"))
    tracks, stops = _tracks_and_stops([s.pk for s in sessions])
    return [_on_duty_item(s, tracks.get(s.pk), stops.get(s.pk, [])) for s in sessions]


# ── requests ──────────────────────────────────────────────────────────────────────────────────────────────────────────


def _kind_qs(kind, emp):
    from .hr_requests_views import _model

    return (
        _model(kind)
        .objects.filter(employee=emp, status__in=_listed_statuses(kind), **kind.extra_filter)
        .select_related(*kind.select)
        .defer(*(["employee__photo_url"] + (["dept_head__photo_url"] if "dept_head" in kind.select else [])))
    )


def _hidden(kind, obj) -> bool:
    """An attendance edit HR took back (or replaced by a newer one) was never decided by anyone: not listed."""
    if kind.key != "attendance_correction":
        return False
    from .hr_edit_marks import SUPERSEDED_COMMENT, is_withdrawn

    return is_withdrawn(obj) or (obj.status == "rejected" and (obj.review_comment or "") == SUPERSEDED_COMMENT)


def _raw_trail(kind, obj) -> list[dict]:
    from .mobile_approvals_views import category_for, trail_for

    cat = category_for(TRAIL_CATEGORY.get(kind.key))
    if cat is not None:
        return trail_for(cat, obj)
    return approval.trail_of(kind.key, obj)


def _trail(kind, obj, parts: dict, status: str) -> list[dict]:
    """[{role, roleLabel, name, action, at, comment}]: who raised the request (action "submitted"), then every approval /
    rejection in the order it was made (an entry that skipped an earlier step says which, `skipped`). A request decided
    before the approval trail existed shows the decision its own columns kept."""
    if kind.key in ("attendance_correction", "compensation_placement") or getattr(obj, "raised_by_role", None) == "hr":
        submitted = {"role": "hr", "roleLabel": "HR", "name": getattr(obj, "requested_by", None) or "HR"}
    else:
        submitted = {"role": "employee", "roleLabel": "Employee", "name": _name(obj.employee)}
    out = [{**submitted, "action": "submitted", "at": _iso(obj.created_at), "comment": None}]
    decided = [e for e in _raw_trail(kind, obj) if e.get("decision") in ("approved", "rejected")]
    for e in decided:
        entry = {
            "role": e.get("role"),
            "roleLabel": approval.ROLE_LONG.get(e.get("role"), str(e.get("role") or "").upper() or None),
            "name": e.get("by"),
            "action": e.get("decision"),
            "at": _iso(e.get("at")),
            "comment": e.get("comment"),
        }
        if e.get("skipped"):
            entry["skipped"] = list(e["skipped"])
        out.append(entry)
    if status in ("approved", "rejected") and not any(e.get("decision") == status for e in decided):
        from .hr_requests_views import _role

        by, role, at, comment = parts.get("decision") or (None, None, None, None)
        role = _role(role)
        out.append(
            {
                "role": role,
                "roleLabel": approval.ROLE_LONG.get(role) if role else None,
                "name": by,
                "action": status,
                "at": _iso(at),
                "comment": comment,
            }
        )
    return out


def request_json(kind, obj, cfg, extra: dict, *, full: bool = False) -> dict:
    """One REQUEST (see hod_monitor_views.py). `full` adds the approval pipeline block, the raw request date(s) and the
    kind's extra facts (an On-Duty request also carries its On-Duty day: punches, places, journey)."""
    from .hr_requests_views import BUILDERS, _normal_status, _permission

    build = BUILDERS.get(kind.key)
    parts = build(obj) if build else _permission(obj, extra)
    status = _normal_status(kind, obj)
    progress = approval.progress(kind.key, obj, cfg) if (full or status == "pending") else None
    waiting = list((progress or {}).get("waitingFor") or []) if status == "pending" else []
    trail = _trail(kind, obj, parts, status)
    comments = [e["comment"] for e in trail if e.get("comment") and e.get("action") != "submitted"]
    remarks = comments[-1] if comments else ((parts.get("decision") or (None, None, None, None))[3] or None)
    day = parts.get("date")
    category = CATEGORY_OF_KIND[kind.key]
    item = {
        "key": f"{kind.key}-{obj.id}",
        "category": category,
        "categoryLabel": CATEGORY_LABELS[category],
        "title": parts["label"],
        "dates": _dates_text(parts.get("requested"), day, with_note=kind.key != "on_duty"),
        "date": str(day)[:10] if day else None,
        "submittedAt": _iso(obj.created_at),
        "status": status,
        "statusLabel": REQUEST_STATUS_LABELS[status],
        "stage": _roles_text(waiting),
        "reason": parts.get("reason"),
        "remarks": remarks,
        "trail": trail,
        # additive
        "id": obj.id,
        "kind": kind.key,
        "summary": parts.get("summary"),
        "reasonLabel": parts.get("reasonLabel") or "Reason",
        "details": [{"label": a, "value": None if b is None else str(b)} for a, b in parts.get("details") or ()],
        "waitingFor": waiting,
        "rawStatus": obj.status,
    }
    if full:
        # the pipeline and how far it got, without who-may-act-now (canAct / canReject / hrTurn / hrPermitted): the
        # monitor is read-only, nothing here may look like a button
        item["approval"] = {k: v for k, v in (progress or {}).items() if k not in APPROVAL_ACTION_KEYS}
        item["requested"] = parts.get("requested")
        item["extra"] = {k: v for k, v in (parts.get("extra") or {}).items() if k not in HR_ONLY_EXTRA}
        if kind.key == "on_duty":
            tracks, stops = _tracks_and_stops([obj.pk])
            session = _on_duty_qs(obj.employee).get(pk=obj.pk)
            item["onDuty"] = _on_duty_item(session, tracks.get(obj.pk), stops.get(obj.pk, []))
    return item


def _permission_extra() -> dict:
    from .hr_requests_views import _permission_row_builder

    return {"permission": _permission_row_builder()}


def month_requests(emp, first: date, status: str = "all", category: str | None = None) -> dict:
    """{counts, categories, items} of the requests FOR a day of the month (the Requests hub's day rule, date_span.py: a
    leave whose days touch it, a permission / Casual Leave / missing punch / attendance edit by its date, a compensation
    claim by its work date, a Birthday Compensation day by the day it is placed on, an On-Duty request by the day it was
    made). Faceted counts: `counts` (per status) follow the category filter, `categories` (per category) follow the status
    filter. Items newest day first."""
    from .hr_requests_views import _day_q, _normal_status

    span = DaySpan(first, month_last_day(first))
    rows = []  # (category, kind, obj, status)
    for cat_key, _label, kinds in CATEGORIES:
        for key in kinds:
            kind = _hub_kind(key)
            for obj in _kind_qs(kind, emp).filter(_day_q(kind, span)).order_by("-created_at", "-id"):
                if not _hidden(kind, obj):
                    rows.append((cat_key, kind, obj, _normal_status(kind, obj)))
    counts = {s: sum(1 for r in rows if r[3] == s and (category is None or r[0] == category)) for s in STATUSES}
    categories = [
        {"key": key, "label": label, "count": sum(1 for r in rows if r[0] == key and status in ("all", r[3]))}
        for key, label, _kinds in CATEGORIES
    ]
    listed = [r for r in rows if (category is None or r[0] == category) and status in ("all", r[3])]
    extra = _permission_extra()
    cfgs = approval.all_configs()
    items = [request_json(kind, obj, cfgs.get(kind.key), extra) for _c, kind, obj, _s in listed]
    items.sort(key=lambda i: (i["date"] or "", i["submittedAt"] or "", i["id"]), reverse=True)
    return {"counts": counts, "categories": categories, "items": items}


def request_by_key(emp, key: str) -> dict | None:
    """One REQUEST of this employee with its full details, by its key ("leave-12"; a category name works in place of the
    hub kind: "attendance_edit-5", "compensation-9"), or None (unknown key, another employee's request, a hidden one)."""
    kind_key, _sep, raw_id = (key or "").strip().rpartition("-")
    kind_key = KEY_ALIASES.get(kind_key, kind_key)
    if kind_key not in CATEGORY_OF_KIND or not raw_id.isdigit():
        return None
    kind = _hub_kind(kind_key)
    obj = _kind_qs(kind, emp).filter(pk=int(raw_id)).first()
    if obj is None and kind_key == "holiday_work":
        # "compensation-<id>" / "holiday_work-<id>" of a date HR placed on the calendar (the same table, hr_step on)
        kind = _hub_kind("compensation_placement")
        obj = _kind_qs(kind, emp).filter(pk=int(raw_id)).first()
    if obj is None or _hidden(kind, obj):
        return None
    return request_json(kind, obj, approval.get_config(kind.key), _permission_extra(), full=True)
