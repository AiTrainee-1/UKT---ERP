"""
GET /api/employee/attendance/day?date=YYYY-MM-DD (owner brief 2026-12-02): the day sheet of the employee's own attendance
calendar (mobile app + Employee Web App) - every On-Duty session of the day with its punches and journey, and every
request tied to the day, any status. The JSON is built by employee_day_detail.day_detail.

Employee token only (own data; an HR token is 403 employee_only). `date` defaults to today (India); a date that cannot be
read is 400 {error, code: "bad_date"}. Read only.
"""

from __future__ import annotations

import datetime as dt

from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from .auth import get_token_employee_id, require_auth
from .clock import ist_today
from .employee_day_detail import day_detail
from .models import Employee


def _bad(message: str, code: str, status: int = 400) -> Response:
    return Response({"error": message, "code": code}, status=status)


@api_view(["GET"])
@require_auth
def employee_attendance_day(request: Request) -> Response:
    emp_id = get_token_employee_id(request)
    if not emp_id:
        return _bad("Please sign in as an employee to see this.", "employee_only", 403)
    raw = (request.query_params.get("date") or "").strip()
    if raw:
        try:
            day = dt.date.fromisoformat(raw)
        except ValueError:
            return _bad("date must be YYYY-MM-DD", "bad_date")
        if len(raw) != 10 or not (2000 <= day.year <= 2100):
            return _bad("date must be YYYY-MM-DD", "bad_date")
    else:
        day = ist_today()
    emp = Employee.objects.defer("photo_url").filter(pk=emp_id).first()
    if emp is None:
        return _bad("Employee not found", "not_found", 404)
    return Response(day_detail(emp, day))
