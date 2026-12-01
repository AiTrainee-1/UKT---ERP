"""
OT compensation claims on a chosen date (owner brief 2026-11-30): the endpoints. The rules are in ot_claims.py; the full
contract is in api-database-reference.md ("Compensation - OT claims on a chosen date (2026-11-30)"). JSON is camelCase;
errors are {error, code}; request bodies may be camelCase (Employee Web App) or snake_case (mobile app).

Employee (employee token; an HR token gets 403; a production employee gets isStaff false and empty blocks, never a 404:
the apps read a 404 as "an older server"):

    GET  /api/employee/compensation/ot?month=YYYY-MM (optional; the month filter, 2026-12-02, comp_month_view.py)
         -> {isStaff, enabled, today, otClaimsFrom, hod {name, canApprove, problem}, allowance {...}, shift {...}, message,
             view {month, label, isDefault, previous, months}}
         No month: this month's items plus last month's still open while its claim deadline has not passed; ?month=: the
         items earned in that month, every status. A month that is not YYYY-MM: 400 {error, code: "invalid"}.
    GET  /api/employee/compensation/ot/calendar?source=allowance:<id>|overtime:<id>&month=YYYY-MM (default: this month)
         -> {source, month {key, label, first, last, prev, next}, window {from, to}, today, approvalPath, days [...]}
    POST /api/employee/compensation/ot/claims   {source, useDate, reason?} -> 201 {claim, message}
         Type 1: the Department Head alone; Type 2: the Department Head, then HR.
    Withdraw: DELETE /api/employee/compensation/claims/<id> (pending, raised by the employee), as every claim.

HR (require_hr, branch scope; the master switch off refuses writes):

    GET  /api/compensation/ot/balance?employeeId=   -> {employee, isStaff, enabled, today, otClaimsFrom, allowance, shift}
         (permission key compensation.ot: View)
    POST /api/compensation/ot/assign  {employeeId, source, useDate, reason?} -> 201 {claim, message}
         The same path as the older Type 2 Assign ({records: [...], mode}); a body with `source` is this one
         (compensation_views.overtime_assign hands it here). APPROVED at once ("Assigned by HR <name>") and applied; the
         employee gets an in-app notice + a phone push. Needs Edit on compensation.ot.type2 (the path's key) and the
         approval right "compensation_ot"; a Type 1 source also needs Edit on compensation.ot.type1.
    Calendar: GET /api/compensation/placements/calendar?employeeId=&month=&source=allowance:<id>|overtime:<id>
"""

from __future__ import annotations

import logging
from datetime import timedelta

from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from . import comp_month_view as month_view
from . import comp_window as win
from . import compensation_claims as claims
from . import compensation_placement as places
from . import ot_claims
from .auth import get_hr_display_name, require_auth, require_hr
from .branch_scope import scope_to_branch
from .clock import ist_today
from .compensation_shared import employee_json, full_name, parse_date, parse_id
from .models import CompensationConfig, Employee, HolidayWorkClaim, OvertimeRecord

logger = logging.getLogger(__name__)


def _bad(message: str, status: int = 400, code: str = "invalid") -> Response:
    return Response({"error": message, "code": code}, status=status)


def _refused(exc) -> Response:
    return Response(exc.as_json(), status=exc.status)


def _body(data, *names):
    """The first of `names` the body carries, camelCase or snake_case (the mobile app's client converts every key)."""
    if not isinstance(data, dict):
        return None
    for name in names:
        snake = "".join(f"_{c.lower()}" if c.isupper() else c for c in name)
        for key in (name, snake):
            if key in data and data[key] not in (None, ""):
                return data[key]
    return None


def _employee_or_refusal(request: Request):
    from .employee_compensation_views import _employee_only

    return _employee_only(request)


def _empty_blocks() -> dict:
    return {
        "allowance": {
            "enabled": False,
            "available": 0,
            "availableMinutes": 0,
            "pending": 0,
            "used": 0,
            "items": [],
        },
        "shift": {"enabled": False, "available": 0, "availableShifts": 0.0, "pending": 0, "placed": 0, "items": []},
    }


def _claim_payload(claim_id: int, *, for_role: str) -> dict:
    fresh = claims.claim_queryset().get(pk=claim_id)
    return claims.claims_json([fresh], for_role=for_role)[0]


def _month(q, today, cfg, earned=None, kind=None) -> tuple:
    """(first day of the month asked for, window) or (None, window) when it is outside the window. No month = this one
    (or, when this month is outside the claim window of `earned`, the window's first month). An empty claim window (an
    expired item) falls back to the placement window: the source then says it cannot be claimed."""
    low, high = ot_claims.calendar_window(today, cfg, earned, kind)
    if low > high:
        low, high = ot_claims.calendar_window(today, cfg)
    raw = q.get("month")
    if not raw:
        first = today.replace(day=1)
        if places.month_bounds(first)[1] < low or first > high:
            first = low.replace(day=1)
    else:
        first = places.parse_month(raw, today)
    if first is None or places.month_bounds(first)[1] < low or first > high:
        return None, (low, high)
    return first, (low, high)


def _month_json(first, window) -> dict:
    low, high = window
    _, last = places.month_bounds(first)
    prev_last = first - timedelta(days=1)
    next_first = last + timedelta(days=1)
    return {
        "key": places.month_key(first),
        "label": first.strftime("%B %Y"),
        "first": first.isoformat(),
        "last": last.isoformat(),
        "prev": places.month_key(prev_last) if prev_last >= low else None,
        "next": places.month_key(next_first) if next_first <= high else None,
    }


# ───────────────────────────── employee (mobile app / Employee Web App) ─────────────────────────────


@api_view(["GET"])
@require_auth
def employee_ot_compensation(request: Request) -> Response:
    """The employee's OT allowances (Type 1) and OT shift values (Type 2) to place on a chosen date, with their claims."""
    emp, refusal = _employee_or_refusal(request)
    if refusal is not None:
        return refusal
    today = ist_today()
    cfg = CompensationConfig.get()
    base = {"today": today.isoformat(), "otClaimsFrom": ot_claims.cut(cfg).isoformat()}
    if emp.employment_type != "staff":
        return Response(
            {
                "isStaff": False,
                "enabled": False,
                **base,
                "hod": None,
                **_empty_blocks(),
                "message": "OT compensation is for staff employees only.",
                "view": month_view.empty_view(today, request.query_params),
            }
        )
    try:
        view = month_view.MonthView.from_query(
            request.query_params, today, ot_claims.rules_of(cfg), (win.KIND_OT_ALLOWANCE, win.KIND_OT_SHIFT)
        )
    except month_view.MonthError as exc:
        return _bad(str(exc))
    # the employee's own OT rows must exist without anybody opening HR's OT page (best effort, as GET compensation)
    try:
        from .overtime import refresh_employee_overtime

        refresh_employee_overtime(emp, today)
    except Exception:
        logger.exception("Refreshing the OT rows of employee %s failed", emp.pk)
    blocks = ot_claims.items(emp, today=today, cfg=cfg, for_role="employee", view=view)
    return Response(
        {
            "isStaff": True,
            "enabled": bool(blocks["allowance"]["enabled"] or blocks["shift"]["enabled"]),
            **base,
            "hod": ot_claims.hod_json(emp),
            **blocks,
            "message": None,
        }
    )


def _source_record(emp, raw):
    """(source type, record) of the employee's own record named by `raw`, or a ClaimError."""
    source_type, record_id = ot_claims.parse_source(raw)
    record = OvertimeRecord.objects.select_related("employee").filter(pk=record_id, employee=emp).first()
    if record is None:
        raise claims.ClaimError("not_found", "That overtime was not found.", 404)
    return source_type, record


@api_view(["GET"])
@require_auth
def employee_ot_calendar(request: Request) -> Response:
    """One month of the days a source (allowance:<id> | overtime:<id>) may be placed on."""
    emp, refusal = _employee_or_refusal(request)
    if refusal is not None:
        return refusal
    if emp.employment_type != "staff":
        return _bad("OT compensation is for staff employees only.", 403, "not_staff")
    q = request.query_params
    today = ist_today()
    cfg = CompensationConfig.get()
    try:
        source_type, record = _source_record(emp, q.get("source"))
    except claims.ClaimError as exc:
        return _refused(exc)
    first, window = _month(q, today, cfg, record.date, ot_claims.rule_kind(source_type))
    if first is None:
        return _bad(
            f"month must be YYYY-MM between {places.month_key(window[0])} and {places.month_key(window[1])} (the days "
            "it can be placed on)."
        )
    _, last = places.month_bounds(first)
    source = ot_claims.source_json(emp, source_type, record, cfg, assign=False, today=today)
    if source_type == ot_claims.SOURCE_ALLOWANCE:
        minutes = source["minutes"] if source["canClaim"] else None
        days = [
            d.to_json(minutes) for d in ot_claims.allowance_days(emp, first, last, today, cfg=cfg, earned=record.date)
        ]
        path = "Your Department Head"
    else:
        places.refresh_days(emp, first, last, today)
        value = ot_claims.shift_value(record)
        days = [
            ot_claims.shift_day_json(d)
            for d in ot_claims.shift_days(emp, first, last, today, value, cfg=cfg, earned=record.date)
        ]
        path = "Your Department Head, then HR"
    if not source["canClaim"]:
        for d in days:
            d["selectable"] = False
            if "amounts" in d:
                d["amounts"], d["suggested"] = [], None
    return Response(
        {
            "source": source,
            "month": _month_json(first, window),
            "window": {"from": window[0].isoformat(), "to": window[1].isoformat()},
            "today": today.isoformat(),
            "approvalPath": path,
            "hod": ot_claims.hod_json(emp),
            "days": days,
        }
    )


@api_view(["POST"])
@require_auth
def employee_ot_claims(request: Request) -> Response:
    """POST {source, useDate, reason?}: place an OT allowance / OT shift value on a chosen date -> 201 {claim, message}."""
    emp, refusal = _employee_or_refusal(request)
    if refusal is not None:
        return refusal
    data = request.data if isinstance(request.data, dict) else {}
    use_date = parse_date(_body(data, "useDate", "date"))
    if use_date is None:
        return _bad("useDate must be a date (YYYY-MM-DD).")
    try:
        claim = ot_claims.create_claim(
            employee=emp,
            source=_body(data, "source"),
            use_date=use_date,
            reason=_body(data, "reason") or "",
            raised_by_role=HolidayWorkClaim.RAISED_BY_EMPLOYEE,
            raised_by_name=full_name(emp),
            request=request,
        )
    except claims.ClaimError as exc:
        return _refused(exc)
    return Response(
        {
            "claim": _claim_payload(claim.pk, for_role="employee"),
            "message": ot_claims.created_message(claim, assign=False),
        },
        status=201,
    )


# ───────────────────────────── HR portal ─────────────────────────────


def _scoped_employee(request: Request, raw):
    emp_id = parse_id(raw)
    if emp_id is None:
        return None, _bad("employeeId must be a number.")
    emp = (
        scope_to_branch(Employee.objects.select_related("department", "designation", "branch"), request)
        .filter(pk=emp_id)
        .first()
    )
    if emp is None:
        return None, _bad("Employee not found.", 404, "not_found")
    return emp, None


@api_view(["GET"])
@require_hr
def hr_ot_balance(request: Request) -> Response:
    """GET ?employeeId=: one employee's OT allowances and OT shift values (what HR can assign on a date)."""
    q = request.query_params
    emp, error = _scoped_employee(request, q.get("employeeId") or q.get("employee_id"))
    if error:
        return error
    today = ist_today()
    cfg = CompensationConfig.get()
    base = {
        "employee": employee_json(emp),
        "today": today.isoformat(),
        "otClaimsFrom": ot_claims.cut(cfg).isoformat(),
    }
    if emp.employment_type != "staff":
        return Response(
            {
                **base,
                "isStaff": False,
                "enabled": False,
                **_empty_blocks(),
                "message": f"{full_name(emp)} is a production employee: OT compensation is for staff only.",
            }
        )
    blocks = ot_claims.items(emp, today=today, cfg=cfg, for_role="hr")
    return Response(
        {
            **base,
            "isStaff": True,
            "enabled": bool(blocks["allowance"]["enabled"] or blocks["shift"]["enabled"]),
            **blocks,
            "message": None,
        }
    )


def _may_edit(request: Request, key: str) -> bool:
    """Whether the HR account behind `request` has Edit on permission key `key` (a super administrator always has)."""
    from .models import HRUser
    from .permission_registry import effective_permissions, resolve_permission

    user_id = (getattr(request, "jwt_user", None) or {}).get("hrUserId")
    hr = HRUser.objects.select_related("role").filter(pk=user_id, is_active=True).first() if user_id else None
    if hr is None:
        return False
    if hr.is_super_admin:
        return True
    return resolve_permission(effective_permissions(hr), key) == "edit"


def hr_ot_assign(request: Request, data: dict) -> Response:
    """POST compensation/ot/assign with {employeeId, source, useDate, reason?} (compensation_views.overtime_assign hands a
    body with `source` here, after its own checks: HR, the master switch, the approval right compensation_ot)."""
    emp, error = _scoped_employee(request, _body(data, "employeeId"))
    if error:
        return error
    use_date = parse_date(_body(data, "useDate", "date"))
    if use_date is None:
        return _bad("useDate must be a date (YYYY-MM-DD).")
    source = _body(data, "source")
    try:
        source_type, _record_id = ot_claims.parse_source(source)
    except claims.ClaimError as exc:
        return _refused(exc)
    if source_type == ot_claims.SOURCE_ALLOWANCE and not _may_edit(request, "compensation.ot.type1"):
        return _bad(
            "Your role may not change Type 1 (Late-in allowance) in Compensation -> OT Detection.",
            403,
            "permission_denied",
        )
    try:
        claim = ot_claims.create_claim(
            employee=emp,
            source=source,
            use_date=use_date,
            reason=_body(data, "reason") or "",
            raised_by_role=HolidayWorkClaim.RAISED_BY_HR,
            raised_by_name=get_hr_display_name(request),
            request=request,
            assign=True,
        )
    except claims.ClaimError as exc:
        return _refused(exc)
    return Response(
        {"claim": _claim_payload(claim.pk, for_role="hr"), "message": ot_claims.created_message(claim, assign=True)},
        status=201,
    )
