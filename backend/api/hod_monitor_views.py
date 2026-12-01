"""
HOD Employee Monitor endpoints (owner brief 2026-11-30): mobile app + Employee Web App, READ-ONLY, Department Heads only.
The JSON is built in hod_monitor.py; api-database-reference.md "HOD Employee Monitor (2026-11-30)" has the full contract.

Every route takes the employee token of an ACTIVE Department Head (mobile_approvals_views._manager_for); anyone else -
an ordinary employee, a deactivated head, an HR token - gets 403 {error, code: "not_hod"}. A head reaches only the people
who really report to them (hod_scope.managed_employee_ids: the one-HOD-per-employee rule with HR's carve-outs), never
their own record, and whatever their can_approve_* switches say: anyone else is 404 {error, code: "not_found"}, the same
as an id that does not exist. Every call is audit-logged (module "hod_monitor", action "view").

    GET /api/manager/monitor/employees?q=
        {manager: {id, name, employeeId}, total, headcount, employees: [EMPLOYEE]}  (active employees, by name; `total`
        = rows sent (after q), `headcount` = every active report)
        EMPLOYEE {id, code, name, designation, department, branch, employmentType, photoUrl|null,
                  today: {status, label, firstPunch, lastPunch, inProgress, isLate}, pendingRequests}
    GET /api/manager/monitor/employees/<id>/attendance?month=YYYY-MM
        {employee: EMPLOYEE, month: {key, label, prev, next}, summary: {present, halfDay, absent, onLeave, holidays,
         late, earlyOut, permissions, shifts, workingDays, inProgressDays}, days: [the GET /api/attendance/employee/<pk>
         row + hasOnDuty, hasLeave, hasCl, hasPermission, hasCompensation]}
    GET /api/manager/monitor/employees/<id>/day?date=YYYY-MM-DD
        {date, dayKind, status, statusLabel, shiftsEarned, shift, punches, late, earlyOut, permissions, compensation,
         leave, casualLeave, onDuty, notes, ...}
    GET /api/manager/monitor/employees/<id>/on-duty?month=YYYY-MM
        {month, items: [{id, date, status, statusLabel, requestedAt, purpose, place, from, to, durationMinutes, punches,
         places, journeyId|null, distanceKm|null, ...}]}
    GET /api/manager/monitor/journeys/<journeyId>
        the JSON of GET /api/tracking/journeys/<id> (geo_tracking.views.journey_payload: track, summary, segments, events,
        path, timeline, punches ...) for a journey of someone this head supervises
    GET /api/manager/monitor/employees/<id>/requests?month=YYYY-MM&status=pending|approved|rejected|all&category=
        {month, status, category, counts: {pending, approved, rejected}, categories: [{key, label, count}],
         items: [REQUEST]}
    GET /api/manager/monitor/employees/<id>/requests/<key>
        one REQUEST with `approval`, `requested`, `extra` (and `onDuty` for an On-Duty request)

Query errors are 400 {error, code}: bad_month, bad_date, bad_status, bad_category.
"""

from __future__ import annotations

from datetime import date

from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from . import hod_monitor as mon
from .audit_utils import log_action
from .auth import require_auth
from .clock import FACTORY_TZ, ist_today
from .employee_photo import photo_links
from .hod_scope import managed_employee_ids
from .mobile_approvals_views import _manager_for
from .mobile_requests_views import parse_month
from .models import DutyTrack, Employee

MODULE = "hod_monitor"
REQUEST_STATUSES = ("all", "pending", "approved", "rejected")


# ── access ────────────────────────────────────────────────────────────────────────────────────────────────────────────


def _head(request: Request):
    """(the active DepartmentManager behind this employee token, None) or (None, the 403 to send)."""
    m, refusal = _manager_for(request)
    if refusal is not None:
        error = (getattr(refusal, "data", None) or {}).get("error") or "Not a department manager"
        return None, Response(
            {"error": f"{error}. The Employee Monitor is only for Department Heads.", "code": "not_hod"}, status=403
        )
    return m, None


def _reports(m) -> set[int]:
    """Everyone who really reports to this head (never the head)."""
    return set(managed_employee_ids(m)) - {m.employee_id}


def _employee_qs():
    # never the stored photo (a base64 picture of up to MBs): the rows send a signed link
    return Employee.objects.select_related("department", "designation", "branch").defer("photo_url")


def _not_found(what: str = "Employee") -> Response:
    return Response({"error": f"{what} not found", "code": "not_found"}, status=404)


def _employee_for(m, pk: int):
    if pk == m.employee_id or pk not in _reports(m):
        return None
    return _employee_qs().filter(pk=pk).first()


def _bad(message: str, code: str) -> Response:
    return Response({"error": message, "code": code}, status=400)


def _month(request: Request):
    """(first day of ?month=YYYY-MM - this month when left out, None) or (None, the 400)."""
    raw = (request.query_params.get("month") or "").strip()
    if not raw:
        return ist_today().replace(day=1), None
    try:
        first = parse_month(raw)
    except ValueError:
        return None, _bad("month must be YYYY-MM", "bad_month")
    if not 2000 <= first.year <= 2100:
        return None, _bad("month must be YYYY-MM", "bad_month")
    return first, None


def _who(emp) -> str:
    return f"{emp.first_name} {emp.last_name} ({emp.employee_code})"


def _log(request: Request, description: str, record_id: int | None = None) -> None:
    log_action(request, "view", MODULE, record_id=record_id, description=f"Department Head viewed {description}")


def _employee_row(emp) -> dict:
    """The list row of one employee (today's chip and pending count included)."""
    return mon.employee_json(
        emp,
        photo_links([emp.id]),
        mon.today_statuses([emp]).get(emp.id),
        mon.pending_counts([emp.id]).get(emp.id, 0),
    )


# ── endpoints ─────────────────────────────────────────────────────────────────────────────────────────────────────────


@api_view(["GET"])
@require_auth
def monitor_employees(request: Request) -> Response:
    m, refusal = _head(request)
    if refusal:
        return refusal
    everyone = list(_employee_qs().filter(id__in=_reports(m), status="active"))
    q = (request.query_params.get("q") or request.query_params.get("search") or "").strip().casefold()[:80]
    rows = everyone
    if q:

        def text(e) -> str:
            parts = [e.first_name, e.last_name, e.employee_code]
            parts += [e.designation.title if e.designation_id and e.designation else ""]
            parts += [e.department.name if e.department_id and e.department else ""]
            return " ".join(p or "" for p in parts).casefold()

        rows = [e for e in everyone if all(term in text(e) for term in q.split()[:5])]
    rows.sort(key=lambda e: (f"{e.first_name} {e.last_name}".strip().casefold(), e.employee_code))
    ids = [e.id for e in rows]
    today = mon.today_statuses(rows)
    pending = mon.pending_counts(ids)
    photos = photo_links(ids)
    _log(
        request, f"the Employee Monitor list ({len(rows)} of {len(everyone)} employees{', search: ' + q if q else ''})"
    )
    return Response(
        {
            "manager": {
                "id": m.id,
                "name": f"{m.employee.first_name} {m.employee.last_name}",
                "employeeId": m.employee_id,
            },
            "total": len(rows),
            "headcount": len(everyone),
            "employees": [mon.employee_json(e, photos, today.get(e.id), pending.get(e.id, 0)) for e in rows],
        }
    )


@api_view(["GET"])
@require_auth
def monitor_attendance(request: Request, pk: int) -> Response:
    m, refusal = _head(request)
    if refusal:
        return refusal
    emp = _employee_for(m, pk)
    if emp is None:
        return _not_found()
    first, bad = _month(request)
    if bad:
        return bad
    body = mon.month_attendance(emp, first)
    block = mon.month_block(first)
    _log(request, f"the attendance of {_who(emp)} for {block['label']}", emp.id)
    return Response({"employee": _employee_row(emp), "month": block, **body})


@api_view(["GET"])
@require_auth
def monitor_day(request: Request, pk: int) -> Response:
    m, refusal = _head(request)
    if refusal:
        return refusal
    emp = _employee_for(m, pk)
    if emp is None:
        return _not_found()
    raw = (request.query_params.get("date") or "").strip()
    try:
        d = date.fromisoformat(raw) if raw else ist_today()
    except ValueError:
        return _bad("date must be YYYY-MM-DD", "bad_date")
    if not 2000 <= d.year <= 2100:
        return _bad("date must be YYYY-MM-DD", "bad_date")
    body = mon.day_detail(emp, d)
    _log(request, f"the attendance of {_who(emp)} on {d:%d-%b-%Y}", emp.id)
    return Response(body)


@api_view(["GET"])
@require_auth
def monitor_on_duty(request: Request, pk: int) -> Response:
    m, refusal = _head(request)
    if refusal:
        return refusal
    emp = _employee_for(m, pk)
    if emp is None:
        return _not_found()
    first, bad = _month(request)
    if bad:
        return bad
    block = mon.month_block(first)
    items = mon.on_duty_items(emp, first)
    _log(request, f"the On-Duty records of {_who(emp)} for {block['label']}", emp.id)
    return Response({"month": block, "items": items})


@api_view(["GET"])
@require_auth
def monitor_requests(request: Request, pk: int) -> Response:
    m, refusal = _head(request)
    if refusal:
        return refusal
    emp = _employee_for(m, pk)
    if emp is None:
        return _not_found()
    first, bad = _month(request)
    if bad:
        return bad
    status = (request.query_params.get("status") or "all").strip().lower()
    if status not in REQUEST_STATUSES:
        return _bad("status must be pending, approved, rejected or all", "bad_status")
    raw_category = (request.query_params.get("category") or "").strip().lower().replace("-", "_")
    category = None if raw_category in ("", "all") else raw_category
    if category is not None and category not in mon.CATEGORY_LABELS:
        return _bad(f"category must be one of: {', '.join(mon.CATEGORY_LABELS)} (or all)", "bad_category")
    block = mon.month_block(first)
    body = mon.month_requests(emp, first, status, category)
    _log(request, f"the requests of {_who(emp)} for {block['label']}", emp.id)
    return Response({"month": block, "status": status, "category": category or "all", **body})


@api_view(["GET"])
@require_auth
def monitor_request_detail(request: Request, pk: int, key: str) -> Response:
    m, refusal = _head(request)
    if refusal:
        return refusal
    emp = _employee_for(m, pk)
    if emp is None:
        return _not_found()
    item = mon.request_by_key(emp, key)
    if item is None:
        return _not_found("Request")
    _log(request, f"the request {item['key']} ({item['title']}) of {_who(emp)}", emp.id)
    return Response(item)


@api_view(["GET"])
@require_auth
def monitor_journey(request: Request, pk: int) -> Response:
    """The recorded route of an On-Duty day of someone this head supervises: exactly GET /api/tracking/journeys/<id>'s
    JSON, whatever the head's On-Duty approval switch says (that route keeps its own rule: tests_hod_journey_access)."""
    from .geo_tracking import serializers
    from .geo_tracking import settings as geo_settings
    from .geo_tracking.views import journey_payload

    m, refusal = _head(request)
    if refusal:
        return refusal
    track = (
        DutyTrack.objects.select_related("employee__department", "branch", "session")
        .defer("employee__photo_url")
        .filter(pk=pk)
        .first()
    )
    if track is None or track.employee_id == m.employee_id or track.employee_id not in _reports(m):
        return _not_found("Journey")
    body = journey_payload(track, serializers.now_utc(), geo_settings.get())
    emp = track.employee
    _log(
        request,
        f"the journey of {_who(emp)} started {track.started_at.astimezone(FACTORY_TZ):%d-%b-%Y %H:%M}",
        track.pk,
    )
    return Response(body)
