"""Working Days Breakdown (owner 2026-11-30): the four figures the employee apps show on Home and Attendance.

    Total Working Days = Days Worked + Holidays + Absent / Leave

owner decisions 2026-11-30:
  * the period is the days SO FAR for the current month (today counts once it is final, i.e. not In progress) and the
    whole month for a past month; a month still to come is empty;
  * Sundays (and a Saturday the employee's shift has off) are NOT working days; company holidays ARE (counted in Total
    and shown on their own as Holidays);
  * a Half Day is half worked and half absent (0.5 + 0.5);
  * Absent / Leave is ONE figure: absent days, approved (unpaid) leave, Casual Leave, a paid birthday leave and a day off
    given from compensation, with the parts kept apart for a "what makes this" line.
A Sunday / holiday / off Saturday the employee worked is not a working day: it is shown as extraDaysWorked so the four
figures still add up. Read-only: works from the day records the caller already computed (compute_month_records).
"""

from __future__ import annotations

import calendar
from datetime import date, timedelta
from decimal import Decimal

HALF = Decimal("0.5")
ONE = Decimal("1")
ZERO = Decimal("0")


def _num(value: Decimal) -> float:
    """0.5 steps as a plain number for JSON (20.0 -> 20, 20.5 -> 20.5)."""
    value = Decimal(value)
    return int(value) if value == value.to_integral_value() else float(value)


def _paid_halves(emp, first: date, last: date) -> tuple[set, dict]:
    """(dates of an approved FULL-day Casual Leave / Birthday Compensation, {date: halves} of approved half days)."""
    from .models import BirthdayCompensationUse, CasualLeaveRequest

    full: set = set()
    halves: dict = {}
    for d, portion in CasualLeaveRequest.objects.filter(
        employee=emp, date__range=(first, last), status=CasualLeaveRequest.STATUS_APPROVED
    ).values_list("date", "portion"):
        if portion == CasualLeaveRequest.PORTION_FULL:
            full.add(d)
        else:
            halves.setdefault(d, set()).add(portion)
    for d, portion in BirthdayCompensationUse.objects.filter(
        employee=emp, use_date__range=(first, last), status=BirthdayCompensationUse.STATUS_APPROVED
    ).values_list("use_date", "portion"):
        if portion == BirthdayCompensationUse.PORTION_FULL:
            full.add(d)
        else:
            halves.setdefault(d, set()).add(portion)
    for d, parts in list(halves.items()):
        if {"first_half", "second_half"} <= parts:
            full.add(d)
            halves.pop(d)
    return full, halves


def working_days_breakdown(emp, year: int, month: int, records, today: date | None = None) -> dict:
    """The Working Days Breakdown of `emp` for one month from its day records (AttendanceDayRecord-like objects with
    date, status, source, first_punch, total_punches, compensation_kind, provisional_until). See the module docstring."""
    from .attendance_final import _holiday_dates_for_month
    from .clock import ist_today
    from .compensation_engine import is_off_day
    from .day_progress import is_in_progress
    from .models import EmployeeShiftAssignment

    today = today or ist_today()
    first = date(year, month, 1)
    last = date(year, month, calendar.monthrange(year, month)[1])
    current = first <= today <= last
    through = last if today > last else (today if current else first - timedelta(days=1))

    by_date = {r.date: r for r in records}
    declared = set(_holiday_dates_for_month(year, month))
    assignments = list(
        EmployeeShiftAssignment.objects.filter(employee=emp, effective_from__lte=last).select_related("shift")
    )
    full_paid, half_paid = _paid_halves(emp, first, last) if through >= first else (set(), {})

    worked = holidays = absent = unpaid_leave = paid_leave = ZERO
    full_days = half_days = extra_worked = weekly_offs = 0
    in_progress_today = False

    d = first
    while d <= through:
        rec = by_date.get(d)
        if rec is not None and d == today and is_in_progress(getattr(rec, "provisional_until", None)):
            in_progress_today = True
            d += timedelta(days=1)
            continue
        punched = rec is not None and bool(rec.first_punch or (getattr(rec, "total_punches", 0) or 0))
        status = rec.status if rec is not None else "absent"
        if d in declared:
            holidays += ONE
            if punched:
                extra_worked += 1
        elif is_off_day(emp, d, assignments):
            weekly_offs += 1
            if punched:
                extra_worked += 1
        elif d in full_paid:
            paid_leave += ONE
        elif status == "present":
            if punched or getattr(rec, "source", "") == "manual":
                if d in half_paid:
                    worked += HALF
                    paid_leave += HALF
                    half_days += 1
                else:
                    worked += ONE
                    full_days += 1
            else:
                # a paid day nobody worked: birthday leave, a day off given from compensation
                paid_leave += ONE
        elif status == "half_shift":
            worked += HALF
            half_days += 1
            if d in half_paid:
                paid_leave += HALF
            else:
                absent += HALF
        elif status == "on_leave":
            unpaid_leave += ONE
        elif status == "holiday":
            holidays += ONE  # a day HR set as a holiday
        else:
            absent += ONE
        d += timedelta(days=1)

    total = worked + holidays + absent + unpaid_leave + paid_leave
    remaining = 0
    d = max(first, through + timedelta(days=1))
    while current and d <= last:
        if d in declared or not is_off_day(emp, d, assignments):
            remaining += 1
        d += timedelta(days=1)
    if in_progress_today and (today in declared or not is_off_day(emp, today, assignments)):
        remaining += 1  # today still counts as a working day to come until it is final

    return {
        "month": month,
        "year": year,
        "from": first.isoformat(),
        "to": through.isoformat() if through >= first else None,
        "isCurrentMonth": current,
        "totalWorkingDays": _num(total),
        "daysWorked": _num(worked),
        "holidays": _num(holidays),
        "absentLeave": _num(absent + unpaid_leave + paid_leave),
        "parts": {
            "fullDays": full_days,
            "halfDays": half_days,
            "absent": _num(absent),
            "unpaidLeave": _num(unpaid_leave),
            "paidLeave": _num(paid_leave),
        },
        "extraDaysWorked": extra_worked,
        "weeklyOffs": weekly_offs,
        "remainingWorkingDays": remaining,
        "inProgressToday": in_progress_today,
    }
