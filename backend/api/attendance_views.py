import calendar
import logging
import threading
from collections import defaultdict
from datetime import date as date_type, datetime, time as time_type, timedelta
from decimal import Decimal

from django.db.models import Count, F, Q
from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from .auth import require_hr, require_auth, get_token_employee_id
from .user_settings import settings_for
from .branch_scope import get_branch_scope, scope_to_branch
from .geo_attendance_views import source_label
from . import production_shift_rules as psr
from .arrival_rules import ZONE_LATE, limits_for as arrival_limits_for, zone_of as arrival_zone_of
from .attendance_final import compensation_marker_json, penalty_early_out_json, permission_flags_json
from .clock import ist_today
from .day_progress import progress_fields
from .unit_labels import unit_label
from .models import (
    Attendance, AttendanceDayRecord, AttendanceLog, Employee, EmployeePermission, EmployeeShiftAssignment,
    LeaveRequest, DailyShiftLog, MonthlyShiftSummary, Holiday,
    ProductionShiftConfig, ProductionShiftSegment, PayrollSettings,
)

logger = logging.getLogger(__name__)

# API key the AiFace-Mars device must send in the X-Device-Key header.
# Set BIOMETRIC_API_KEY in your .env file -never hardcode this value.


# ── Production shift days (production_shift_rules.py) ────────────────────────
#
# From the date the shift-table rules take over, a PRODUCTION employee's day is the shift DAY, not the calendar date: a
# night worker's closing punch made at 05:30 the next morning belongs to the day the night began on (the engine does the
# same in compute_day_record). The pages below that list a day's punches straight from AttendanceLog therefore resolve
# the session with the engine's own pure resolver, so what they show is what the day record (and payroll) was judged on.
# Nothing here writes. An earlier date, a switched-off table and every staff member keep the raw punches of the date.


class _LogWindow:
    """{date: [AttendanceLog]} as production_shift_rules wants it: {date: [(seconds since that date's midnight, log)]},
    built lazily per date."""

    def __init__(self, logs_by_date):
        self._logs = logs_by_date
        self._cache: dict = {}

    def get(self, day, default=None):
        if day not in self._cache:
            self._cache[day] = [(psr.time_to_s(log.punch_time), log) for log in self._logs.get(day, ())]
        return self._cache[day]


def _resolve_shift_day(logs_by_date: dict, d: date_type, ruleset, manual, employee_id: int | None = None) -> list:
    """[(seconds since d's midnight, AttendanceLog), ...] of production shift day `d`, night sessions resolved by the
    engine's own resolver with its guards (days the rules do not judge and manual override days neither consume nor
    are closed; a 06:00-on morning punch is the next day's early arrival). `logs_by_date` must hold the punches back to
    the first night-session sync point."""
    return psr.resolve_day(_LogWindow(logs_by_date), d, **psr.session_kwargs(ruleset, manual, employee_id))


def _production_shift_days(emp, d_from: date_type, d_to: date_type):
    """(ruleset, {date: resolved punches}) for one production employee: every date of [d_from, d_to] that the new rules
    judge and HR has not overridden. (None, {}) for a staff member or when no date of the range is in force; two punch /
    override queries and the rule tables, whatever the number of days."""
    if emp.employment_type != "production":
        return None, {}
    ruleset = psr.rules_for_day(ProductionShiftConfig.get(), d_to)
    if ruleset is None:
        return None, {}
    lo = d_from - timedelta(days=psr.MAX_CHAIN_DAYS)
    hi = d_to + timedelta(days=1)
    logs_by_date: dict = {}
    for log in AttendanceLog.objects.filter(employee=emp, date__gte=lo, date__lte=hi).order_by("punch_time"):
        logs_by_date.setdefault(log.date, []).append(log)
    manual = set(
        AttendanceDayRecord.objects.filter(employee=emp, source="manual", date__gte=lo, date__lte=hi).values_list(
            "date", flat=True
        )
    )
    out = {}
    day = d_from
    while day <= d_to:
        if day not in manual and ruleset.applies(day):
            out[day] = _resolve_shift_day(logs_by_date, day, ruleset, manual, emp.pk)
        day += timedelta(days=1)
    return ruleset, out


def _production_roster_days(employee_ids, d: date_type, prod_config=None):
    """(ruleset, {employee id: resolved punches of shift day d}) for the production employees of a roster, from the
    engine's roster prefetch (production_prefetch_for_day: one punch query, one override query, and one more only for
    employees on a very long run of nights). (None, {}) while the rules do not judge `d`. An employee HR overrode by
    hand on `d` has no entry (the caller keeps the raw punches)."""
    from .attendance_final import production_prefetch_for, production_prefetch_for_day

    ids = list(employee_ids)
    if not ids:
        return None, {}
    pf = production_prefetch_for_day(ids, d, prod_config)
    ruleset = pf["prod_ruleset"]
    if ruleset is None:
        return None, {}
    out = {}
    for eid in ids:
        mine = production_prefetch_for(pf, eid)
        if d in mine["prod_manual_dates"]:
            continue
        out[eid] = _resolve_shift_day(mine["prod_logs_by_date"], d, ruleset, mine["prod_manual_dates"], eid)
    return ruleset, out


def _shift_day_punch_dicts(resolved: list, d: date_type, seconds: bool = False) -> list:
    """The punches of a resolved shift day as the pages list them: IN/OUT by position, and `nextDay: true` on a closing
    punch that was made on the following calendar date (a night worker's 05:30)."""
    fmt = "%H:%M:%S" if seconds else "%H:%M"
    out = []
    for i, (_secs, log) in enumerate(resolved):
        item = {
            "time": log.punch_time.strftime(fmt),
            "type": "IN" if i % 2 == 0 else "OUT",
            "source": log.source,
            "sourceLabel": source_label(log.source),
        }
        if log.date > d:
            item["nextDay"] = True
        out.append(item)
    return out


# ── Every punch of a day, for display (Staff / Production Attendance) ────────────────────────────────────────────────
#
# The list and the employee search show EVERY punch an employee made, not only the ones a day's verdict is built from:
#   * the counted punches (AttendanceLog, any source: biometric device / ADMS / connector / Excel import, Office Geo Punch,
#     approved On-Duty and Missing Punch, HR entries, Punch View edits, Auto Attendance), IN / OUT by position exactly as
#     the other pages label them;
#   * on a production day the shift-table rules judge, the two raw punches the engine does not count on that day, marked
#     counted: false - the morning punch that closes the PREVIOUS day's night shift (it is listed there, nextDay) and a
#     double tap within the engine's tap gap;
#   * On-Duty punches still held for HR (OnDutyPunchVerification "pending") or turned down ("rejected"): they are not in
#     AttendanceLog until HR approves them, so they are added from there, counted: false.
# Display only: nothing here feeds a verdict, and every list is built from rows the caller already loaded.

VERIFICATION_LABELS = {"pending": "On-Duty (awaiting HR)", "rejected": "On-Duty (rejected)"}


def _punch_entry(log, d: date_type, ptype: str) -> dict:
    item = {
        "date": log.date.isoformat(),
        "time": log.punch_time.strftime("%H:%M:%S"),
        "type": ptype,
        "source": log.source,
        "sourceLabel": source_label(log.source),
    }
    if log.date > d:
        item["nextDay"] = True
    return item


def punch_kind(source: str | None) -> str:
    """The family of a punch's source, for the apps' day sheet: biometric | geo | on_duty | ot | missing_punch | hr | auto."""
    s = str(source or "")
    if s == "on_duty_ot":
        return "ot"
    if s.startswith("on_duty"):
        return "on_duty"
    if s.startswith("geo"):
        return "geo"
    if s.startswith("missing_punch"):
        return "missing_punch"
    if s in ("manual", "punch_view", "hr_edit") or s.startswith("hr") or s.startswith("override"):
        return "hr"
    if s.startswith("auto"):
        return "auto"
    return "biometric"


def _verification_entry(v) -> dict:
    return {
        "date": v.punch_date.isoformat(),
        "time": v.punch_time.strftime("%H:%M:%S"),
        "type": v.punch_type,
        "source": f"on_duty:{v.status}",
        "sourceLabel": VERIFICATION_LABELS.get(v.status, "On-Duty"),
        "counted": False,
        "verification": v.status,
    }


def _display_punches(d: date_type, counted: list, raw: list | None = None, verifications=()) -> list[dict]:
    """Every punch of day `d` (see above), oldest first. `counted` = the punches the day is judged on, in order (the raw
    punches of the date, or the resolved shift day of a production worker); `raw` = the date's own AttendanceLog rows when
    `counted` is a resolved shift day (None otherwise: then every raw punch is already counted)."""
    out = [_punch_entry(log, d, "IN" if i % 2 == 0 else "OUT") for i, log in enumerate(counted)]
    if raw:
        counted_ids = {log.id for log in counted}
        extras = [log for log in raw if log.id not in counted_ids]
        if extras:
            # the resolver drops a double tap first and then, when the previous night took it, the date's first kept punch
            ordered = sorted(raw, key=lambda log: (log.punch_time, log.id))
            first_kept = ordered[0].punch_time
            counted_times = {log.punch_time for log in counted if log.date == d}
            closes_previous = first_kept not in counted_times
            for log in extras:
                item = _punch_entry(log, d, log.punch_type)
                item["counted"] = False
                item["note"] = "previous_shift" if closes_previous and log.punch_time == first_kept else "double_tap"
                out.append(item)
    out.extend(_verification_entry(v) for v in verifications)
    out.sort(key=lambda p: (p["date"], p["time"]))
    return out


def _held_verifications(employee_ids, d_from: date_type, d_to: date_type) -> dict:
    """{(employee id, date): [OnDutyPunchVerification]} of the On-Duty punches still waiting for HR or turned down, in
    one query."""
    from .models import OnDutyPunchVerification

    out: dict = defaultdict(list)
    qs = OnDutyPunchVerification.objects.filter(
        punch_date__gte=d_from,
        punch_date__lte=d_to,
        status__in=[OnDutyPunchVerification.STATUS_PENDING, OnDutyPunchVerification.STATUS_REJECTED],
    ).only("employee_id", "punch_date", "punch_time", "punch_type", "status")
    if employee_ids is not None:
        qs = qs.filter(employee_id__in=list(employee_ids))
    for v in qs.order_by("punch_date", "punch_time", "id"):
        out[(v.employee_id, v.punch_date)].append(v)
    return out


# ── Leave / Casual Leave / On-Duty of a day (Staff / Production Attendance) ──────────────────────────────────────────

LEAVE_STATES = ("on_duty", "cl", "on_leave", "leave_applied")


def _day_leave_facts(d: date_type, employee_ids) -> tuple[dict, dict, dict]:
    """({employee id: LeaveRequest}, {employee id: CasualLeaveRequest}, {employee id: On-Duty state}) for day `d`, in
    five queries for the whole roster: a leave request (approved first, then pending; a full day before a half day) and a
    Casual Leave request (approved first, then pending) that cover `d`, and where an On-Duty request stands that day
    (payroll_calendar.on_duty_states_by_employee: the same rules the payroll calendar shows)."""
    from .models import CasualLeaveRequest
    from .payroll_calendar import on_duty_states_by_employee

    rank = {"approved": 0, "pending": 1}
    leave_by_emp: dict = {}
    for lr in LeaveRequest.objects.filter(
        status__in=["approved", "pending"], start_date__lte=str(d), end_date__gte=str(d)
    ).only("employee_id", "type", "status", "is_half_day", "half_day_slot", "reason", "start_date", "end_date"):
        held = leave_by_emp.get(lr.employee_id)
        if held is None or (rank[lr.status], lr.is_half_day) < (rank[held.status], held.is_half_day):
            leave_by_emp[lr.employee_id] = lr
    cl_by_emp: dict = {}
    for cl in CasualLeaveRequest.objects.filter(date=d, status__in=["approved", "pending"]).only(
        "employee_id", "status", "portion", "reason"
    ):
        held = cl_by_emp.get(cl.employee_id)
        if held is None or rank[cl.status] < rank[held.status]:
            cl_by_emp[cl.employee_id] = cl
    od_by_emp = {emp_id: days[d] for emp_id, days in on_duty_states_by_employee(employee_ids, d, d).items() if d in days}
    return leave_by_emp, cl_by_emp, od_by_emp


def _leave_state_fields(leave, cl, od) -> dict:
    """The additive leave keys of a daily-list row. leaveState: "on_duty" (an On-Duty request HR approved covers the day)
    > "cl" (approved Casual Leave) > "on_leave" (approved leave, a half day included) > "leave_applied" (a leave or
    Casual Leave request for the day still waiting for approval) > null. Descriptive only: `status` is untouched."""
    from .payroll_calendar import ON_DUTY_APPROVED_STATES

    if od is not None and od["state"] in ON_DUTY_APPROVED_STATES:
        state = "on_duty"
    elif cl is not None and cl.status == "approved":
        state = "cl"
    elif leave is not None and leave.status == "approved":
        state = "on_leave"
    elif (leave is not None and leave.status == "pending") or (cl is not None and cl.status == "pending"):
        state = "leave_applied"
    else:
        state = None
    return {
        "leaveState": state,
        "leave": (
            {
                "status": leave.status,
                "type": leave.type,
                "isHalfDay": bool(leave.is_half_day),
                "halfDaySlot": leave.half_day_slot,
                "startDate": str(leave.start_date)[:10],
                "endDate": str(leave.end_date)[:10],
                "reason": leave.reason,
            }
            if leave is not None
            else None
        ),
        "casualLeave": (
            {"status": cl.status, "portion": cl.portion, "reason": cl.reason} if cl is not None else None
        ),
        "onDuty": od,
    }


def _today() -> date_type:
    return ist_today()


def _parse_date(s) -> date_type:
    if s:
        try:
            return date_type.fromisoformat(str(s))
        except (ValueError, TypeError):
            pass
    return _today()


def _punched_ids(d: date_type) -> set[int]:
    return set(
        AttendanceLog.objects.filter(date=d)
        .values_list("employee_id", flat=True)
        .distinct()
    )


def _manual_present_ids(d: date_type) -> set[int]:
    return set(
        Attendance.objects.filter(date=str(d), present=True)
        .values_list("employee_id", flat=True)
    )


def _bio_punched_ids(d: date_type) -> set[int]:
    """Employees with an actual biometric-device punch today. Unlike the
    Attendance table (present=True), which biometric sync ALSO writes to as
    a side effect and so can't tell biometric from manual apart on its own,
    AttendanceLog.source reliably distinguishes them."""
    return set(
        AttendanceLog.objects.filter(date=d, source__startswith="biometric")
        .values_list("employee_id", flat=True)
        .distinct()
    )


def _leave_ids(d: date_type) -> set[int]:
    return set(
        LeaveRequest.objects.filter(
            status="approved", is_half_day=False,
            start_date__lte=str(d),
            end_date__gte=str(d),
        ).values_list("employee_id", flat=True)
    )


def _half_day_leave_slots(d: date_type) -> dict[int, str]:
    """{employee_id: "morning"|"afternoon"} for approved Half-Day Leave on d."""
    return dict(
        LeaveRequest.objects.filter(
            status="approved", is_half_day=True, start_date=str(d),
        ).values_list("employee_id", "half_day_slot")
    )


def _assignments_on(employee_ids, d: date_type) -> dict[int, EmployeeShiftAssignment]:
    """{employee_id: the shift assignment in force on d} for many employees in ONE query: the per-employee pick
    (effective on d, the latest start wins) with the shift loaded."""
    out: dict[int, EmployeeShiftAssignment] = {}
    if not employee_ids:
        return out
    rows = (
        EmployeeShiftAssignment.objects
        .filter(employee_id__in=list(employee_ids), effective_from__lte=d)
        .filter(Q(effective_to__isnull=True) | Q(effective_to__gte=d))
        .select_related("shift")
        .order_by("-effective_from", "-id")
    )
    for row in rows:
        out.setdefault(row.employee_id, row)
    return out


def _late_count(d: date_type, allowed_ids: set[int] | None = None) -> int:
    """Employees whose first punch fell in the Late window: after their shift start + grace, but not so late that
    it is a quarter-shift or second-half arrival (those are not Late - see arrival_rules.py).

    That is a judgement of the raw punch against the plain shift. Where the attendance engine has already judged the
    day (an AttendanceDayRecord exists) ITS verdict decides instead: it knows what a raw punch cannot - a company-
    announced late-in window, a Type 1 next-day allowance, a paid birthday, an approved permission, a compensation day -
    so this card never shows a Late that the day records, the late pool and payroll do not have. A day not judged yet
    keeps the raw verdict."""
    settings = PayrollSettings.get()
    logs = (
        AttendanceLog.objects
        .filter(date=d, punch_type=AttendanceLog.PUNCH_IN)
        .order_by("employee_id", "punch_time")
    )
    first_punch: dict[int, time_type] = {}
    for log in logs:
        if log.employee_id not in first_punch:
            first_punch[log.employee_id] = log.punch_time

    # Production, once the shift-table rules judge this date: late is the day's resolved first punch against the shift
    # group it falls in (+ the rules' grace), exactly the day record's verdict - not the assigned shift template, and a
    # closing punch of last night's session is not an arrival at all.
    prod_ids = (
        set(
            Employee.objects.filter(id__in=list(first_punch), employment_type="production").values_list(
                "id", flat=True
            )
        )
        if first_punch
        else set()
    )
    prod_ruleset, prod_days = _production_roster_days(prod_ids, d) if prod_ids else (None, {})

    # The shift in force on d of everyone judged on the raw punch below: one query for all of them, not one each (the
    # mobile Home screen of every employee asks for today's count).
    assignment_of = _assignments_on(
        [
            emp_id
            for emp_id in first_punch
            if (allowed_ids is None or emp_id in allowed_ids) and not (prod_ruleset is not None and emp_id in prod_ids)
        ],
        d,
    )

    late_ids = []
    for emp_id, pt in first_punch.items():
        if allowed_ids is not None and emp_id not in allowed_ids:
            continue
        if prod_ruleset is not None and emp_id in prod_ids:
            if emp_id not in prod_days:
                late_ids.append(emp_id)  # HR overrode the day by hand: its record decides below
                continue
            resolved = prod_days[emp_id]
            if resolved and psr.judge_day(prod_ruleset, d, resolved[0][0], None, emp_id).is_late:
                late_ids.append(emp_id)
            continue
        asgn = assignment_of.get(emp_id)
        if asgn and asgn.shift.start_time:
            # Whole minutes: a punch at 9:10:20 against a 9:10 limit is on time, as everywhere else.
            limits = arrival_limits_for(asgn.shift, settings)
            if arrival_zone_of(pt.hour * 3600 + pt.minute * 60 + pt.second, limits, False) == ZONE_LATE:
                late_ids.append(emp_id)
    if not late_ids:
        return 0
    judged = dict(
        AttendanceDayRecord.objects.filter(date=d, employee_id__in=late_ids).values_list("employee_id", "is_late")
    )
    return sum(1 for emp_id in late_ids if judged.get(emp_id, True))


# ── Summary ──────────────────────────────────────────────────────────────────

@api_view(["GET"])
@require_hr
def attendance_summary(request: Request) -> Response:
    d = _parse_date(request.query_params.get("date"))
    yesterday = d - timedelta(days=1)
    emp_type = request.query_params.get("employmentType")  # staff | production | None
    branch_id = get_branch_scope(request)

    base_qs = Employee.objects.filter(status="active")
    if branch_id is not None:
        base_qs = base_qs.filter(branch_id=branch_id)
    if emp_type:
        base_qs = base_qs.filter(employment_type=emp_type)
    restrict_ids = set(base_qs.values_list("id", flat=True)) if (emp_type or branch_id is not None) else None

    total = base_qs.count()
    prod_qs = Employee.objects.filter(status="active", employment_type="production")
    staff_qs = Employee.objects.filter(status="active", employment_type="staff")
    if branch_id is not None:
        prod_qs = prod_qs.filter(branch_id=branch_id)
        staff_qs = staff_qs.filter(branch_id=branch_id)
    prod_total = prod_qs.count()
    staff_total = staff_qs.count()

    all_punched_ids = _punched_ids(d)
    bio_ids = _bio_punched_ids(d)
    manual_ids = _manual_present_ids(d)
    if restrict_ids is not None:
        all_punched_ids &= restrict_ids
        bio_ids &= restrict_ids
        manual_ids &= restrict_ids
    present_ids = all_punched_ids | manual_ids

    # Production / Staff breakdown of present
    present_emp_types = dict(
        Employee.objects.filter(id__in=present_ids)
        .values_list("id", "employment_type")
    )
    prod_present = sum(1 for t in present_emp_types.values() if t == "production")
    staff_present = sum(1 for t in present_emp_types.values() if t == "staff")

    present_today = len(present_ids)
    not_punched = max(0, total - present_today)

    # Yesterday stats
    y_bio = _punched_ids(yesterday)
    y_manual = _manual_present_ids(yesterday)
    if restrict_ids is not None:
        y_bio &= restrict_ids
        y_manual &= restrict_ids
    y_present_ids = y_bio | y_manual
    y_leave = _leave_ids(yesterday)
    if restrict_ids is not None:
        y_leave &= restrict_ids
    y_late = _late_count(yesterday, restrict_ids)
    max(0, total - len(y_present_ids) - len(y_leave & (set(range(total + 1)) - y_present_ids)))

    return Response({
        "date": str(d),
        "totalEmployees": total,
        "productionTotal": prod_total,
        "staffTotal": staff_total,
        "presentToday": present_today,
        "biometricPresent": len(bio_ids),
        "manualPresent": len(present_ids - bio_ids),
        "productionPresent": prod_present,
        "staffPresent": staff_present,
        "notPunched": not_punched,
        "productionNotPunched": max(0, prod_total - prod_present),
        "staffNotPunched": max(0, staff_total - staff_present),
        "yesterday": {
            "date": str(yesterday),
            "present": len(y_present_ids),
            "absent": max(0, total - len(y_present_ids) - len(y_leave)),
            "late": y_late,
            "onLeave": len(y_leave),
        },
    })


# ── Company-wide "Today's Overview" (Attendance Search page) ────────────────

@api_view(["GET"])
@require_hr
def attendance_company_summary(request: Request) -> Response:
    """Today's company-wide attendance breakdown (Staff + Production
    combined) for the Attendance Search page's overview cards. Present/
    Half-Shift/Shift-units require the real compute_day_record engine (the
    cheap raw-punch helpers above have no Half-Shift or shift-unit concept),
    so this reuses it per active employee -same figures the page's own
    per-employee search already shows, not a separate approximation.

    Everything compute_day_record() would otherwise look up one employee at
    a time (punches, shift assignment, approved permission, existing day
    record) is bulk-fetched here ONCE across the whole roster and handed
    down per employee via `prefetch` -the same prefetch-dict shape
    compute_month_records() already uses for one employee across many days,
    just sliced the other way (many employees, one day). Calling
    compute_day_record with no prefetch at all across a ~230-employee roster
    measured at ~57s per request; this keeps it to a small, fixed number of
    bulk queries regardless of roster size."""
    from .attendance_final import (
        compensation_prefetch_for_day, compute_day_record, production_prefetch_for, production_prefetch_for_day,
    )
    from .models import AttendanceDayRecord, EmployeeShiftAssignment

    d = _today()
    branch_id = get_branch_scope(request)

    # The engine never reads the photo (a base64 data URL, up to ~2 MB per employee): not loaded for the whole roster.
    employees_qs = Employee.objects.filter(status="active").defer("photo_url")
    if branch_id is not None:
        employees_qs = employees_qs.filter(branch_id=branch_id)
    employees = list(employees_qs)
    emp_ids = [e.id for e in employees]

    ps = settings_for(request)
    prod_config = ProductionShiftConfig.get()
    prod_segments = list(ProductionShiftSegment.objects.filter(is_active=True))
    leave_ids_today = _leave_ids(d)
    half_day_leave_slots_today = _half_day_leave_slots(d)
    is_holiday_today = Holiday.objects.filter(date=d).exists()

    yesterday = d - timedelta(days=1)
    logs_by_emp_date: dict[int, dict] = {}
    for log in AttendanceLog.objects.filter(
        employee_id__in=emp_ids, date__gte=yesterday, date__lte=d,
    ).order_by("punch_time"):
        logs_by_emp_date.setdefault(log.employee_id, {}).setdefault(log.date, []).append(log)

    assignments_by_emp: dict[int, list] = {}
    for a in (
        EmployeeShiftAssignment.objects.filter(employee_id__in=emp_ids, effective_from__lte=d)
        .filter(Q(effective_to__isnull=True) | Q(effective_to__gte=yesterday))
        .select_related("shift")
    ):
        assignments_by_emp.setdefault(a.employee_id, []).append(a)

    existing_records_by_emp: dict[int, dict] = {}
    for r in AttendanceDayRecord.objects.filter(employee_id__in=emp_ids, date=d):
        existing_records_by_emp.setdefault(r.employee_id, {})[r.date] = r

    manual_present_by_emp: dict[int, set] = {}
    for emp_id in Attendance.objects.filter(
        employee_id__in=emp_ids, date=d.isoformat(), present=True,
    ).values_list("employee_id", flat=True):
        manual_present_by_emp.setdefault(emp_id, set()).add(d)

    permissions_by_emp: dict[int, dict] = {}
    for p in EmployeePermission.objects.filter(
        employee_id__in=emp_ids, date=d, status="approved",
    ).order_by("updated_at"):
        permissions_by_emp.setdefault(p.employee_id, {}).setdefault(p.date, []).append(p)

    # The OT / Compensation switches, rules, announcements and relaxation for the day: once for the whole roster.
    comp_prefetch = compensation_prefetch_for_day(ps, d, emp_ids)
    # Production night sessions (shift-table rules): the whole roster's look-back punches in ONE query instead of one per
    # production employee; nothing beyond the config row is read while the rules do not judge today.
    prod_pf = production_prefetch_for_day(
        [e.id for e in employees if e.employment_type == "production"], d, prod_config,
    )

    present = half_shift = absent = on_leave = late = 0
    total_shifts_earned = Decimal("0")
    for emp in employees:
        is_production = emp.employment_type == "production"
        emp_logs_by_date = logs_by_emp_date.get(emp.id, {})
        prefetch = {
            "assignments": assignments_by_emp.get(emp.id, []),
            "existing_day_records": existing_records_by_emp.get(emp.id, {}),
            "manual_attendance_dates": manual_present_by_emp.get(emp.id, set()),
            "night_logs_by_date": emp_logs_by_date,
            "approved_permissions_by_date": permissions_by_emp.get(emp.id, {}),
            **comp_prefetch,
            **(production_prefetch_for(prod_pf, emp.id) if is_production else {}),
        }
        rec = compute_day_record(
            emp, d,
            punch_logs=emp_logs_by_date.get(d, []),
            settings=ps,
            leave_dates={d} if emp.id in leave_ids_today else set(),
            holiday_dates={d} if is_holiday_today else set(),
            half_day_leave_dates={d: half_day_leave_slots_today[emp.id]} if emp.id in half_day_leave_slots_today else None,
            prod_config=prod_config if is_production else None,
            prod_segments=prod_segments if is_production else None,
            prefetch=prefetch,
        )
        if rec.status == "present":
            present += 1
        elif rec.status == "half_shift":
            half_shift += 1
        elif rec.status == "on_leave":
            on_leave += 1
        elif rec.status == "absent":
            absent += 1
        if rec.is_late:
            late += 1
        total_shifts_earned += rec.shifts_earned or Decimal("0")

    permission_today = EmployeePermission.objects.filter(
        date=d, status="approved", employee_id__in=emp_ids
    ).count()

    return Response({
        "date": str(d),
        "totalEmployees": len(employees),
        "present": present,
        "halfShift": half_shift,
        "absent": absent,
        "onLeave": on_leave,
        "late": late,
        "permission": permission_today,
        "totalShiftsEarned": float(total_shifts_earned),
    })


# ── Mobile Home -"Today at a Glance" + Live Feed ─────────────────────────────

@api_view(["GET"])
@require_auth
def mobile_home_summary(request: Request) -> Response:
    """Company-wide today snapshot for the mobile app's Home screen -scoped
    to the requesting employee's own branch (derived from their own row,
    since get_branch_scope() only ever resolves for HR tokens). Reuses the
    exact same counting helpers as attendance_summary (HR portal) so the two
    can never disagree on what "present"/"late" means for the same day."""
    d = _today()
    token_emp_id = get_token_employee_id(request)
    branch_id = None
    if token_emp_id:
        branch_id = Employee.objects.filter(pk=token_emp_id).values_list("branch_id", flat=True).first()

    base_qs = Employee.objects.filter(status="active")
    if branch_id is not None:
        base_qs = base_qs.filter(branch_id=branch_id)
    restrict_ids = set(base_qs.values_list("id", flat=True)) if branch_id is not None else None

    total = base_qs.count()
    present_ids = _punched_ids(d) | _manual_present_ids(d)
    leave_ids = _leave_ids(d)
    if restrict_ids is not None:
        present_ids &= restrict_ids
        leave_ids &= restrict_ids
    present_today = len(present_ids)
    absent_today = max(0, total - present_today - len(leave_ids))
    late_today = _late_count(d, restrict_ids)

    permission_qs = EmployeePermission.objects.filter(date=d, status="approved")
    if restrict_ids is not None:
        permission_qs = permission_qs.filter(employee_id__in=restrict_ids)
    permission_today = permission_qs.count()

    return Response({
        "date": str(d),
        "presentToday": present_today,
        "absentToday": absent_today,
        "lateToday": late_today,
        "permissionToday": permission_today,
    })


@api_view(["GET"])
@require_auth
def attendance_live_feed(request: Request) -> Response:
    """Today's own punches ticker for the mobile Home screen -self-scoped
    to the requesting employee only (never another employee's punches).
    IN/OUT is derived by time-position within the employee's day -never
    the raw stored punch_type -same rule as attendance_employee_history,
    since biometric devices often record every punch as IN."""
    d = _today()
    try:
        limit = min(max(int(request.query_params.get("limit") or 20), 1), 50)
    except (TypeError, ValueError):
        limit = 20

    token_emp_id = get_token_employee_id(request)

    logs_qs = AttendanceLog.objects.filter(date=d).select_related(
        "employee", "employee__department"
    ).order_by("employee_id", "punch_time")
    if token_emp_id:
        logs_qs = logs_qs.filter(employee_id=token_emp_id)

    items = []
    position_by_emp: dict[int, int] = defaultdict(int)
    for log in logs_qs:
        position = position_by_emp[log.employee_id]
        position_by_emp[log.employee_id] += 1
        emp = log.employee
        items.append({
            "employeeName": f"{emp.first_name} {emp.last_name}",
            "department": emp.department.name if emp.department_id and emp.department else None,
            "event": "in" if position % 2 == 0 else "out",
            "time": log.punch_time.strftime("%H:%M"),
            "date": str(d),
            "_sortKey": log.punch_time,
        })

    items.sort(key=lambda item: item["_sortKey"], reverse=True)
    for item in items:
        del item["_sortKey"]

    return Response({"items": items[:limit]})


# ── Daily employee list ───────────────────────────────────────────────────────

def _daily_compensation_records(ps, d: date_type, employees, logs_by_emp, leave_emp_ids) -> dict:
    """{employee_id: AttendanceDayRecord} of the STAFF whose day `d` compensation counts whatever the punches say: a paid
    birthday leave, or a relaxation HR assigned / redeemed for that date. The daily list is punch-based, so without this
    such an employee would read Absent. Master switch off = nothing is queried or computed; on, the context is built once
    and only the few affected employees go through the day engine (the same compute_day_record every other screen uses),
    so the wording and the numbers can never differ from the Report Log or the history dialog.

    Birthdays: before CompensationConfig.claims_from (compensation_engine.birthday_rule "old") a birthday is paid whatever
    the punches. From it on ("new") only a birthday nobody punched on is paid birthday leave (the day carries the
    "birthday" marker); a worked birthday is a normal day, so a birthday employee with punches and no relaxation is not
    computed here and only a day the engine marked "birthday" is kept."""
    if not getattr(ps, "compensation_feature_enabled", False):
        return {}
    from . import compensation_engine as comp
    from .attendance_final import compensation_prefetch_for_day, compute_day_record

    staff = [e for e in employees if e.employment_type == "staff"]
    if not staff:
        return {}
    prefetch = compensation_prefetch_for_day(ps, d, [e.id for e in staff])
    ctx = prefetch["compensation_ctx"]
    holiday_dates = {d} if Holiday.objects.filter(date=d).exists() else set()
    half_slots = None
    records: dict = {}
    for emp in staff:
        relaxed = bool(comp.relaxation_entries(emp, d, ctx))
        rule = comp.birthday_rule(emp, d, ctx)
        new_birthday_leave = rule == comp.BIRTHDAY_RULE_NEW and not logs_by_emp.get(emp.id)
        # Birthday Compensation placed on this day (2026-11-25): paid like a Casual Leave, whatever the punches say
        birthday_comp = comp.birthday_use_on(emp, d, ctx) is not None
        if not (relaxed or rule == comp.BIRTHDAY_RULE_OLD or new_birthday_leave or birthday_comp):
            continue
        if half_slots is None:
            half_slots = _half_day_leave_slots(d)
        rec = compute_day_record(
            emp, d,
            punch_logs=logs_by_emp.get(emp.id, []),
            settings=ps,
            leave_dates={d} if emp.id in leave_emp_ids else set(),
            holiday_dates=holiday_dates,
            half_day_leave_dates={d: half_slots[emp.id]} if emp.id in half_slots else None,
            prefetch=prefetch,
        )
        if rec.compensation_kind and (
            relaxed or rule == comp.BIRTHDAY_RULE_OLD or rec.compensation_kind in ("birthday", comp.KIND_BIRTHDAY_COMP)
        ):
            records[emp.id] = rec
    return records


def _shift_day_fields(shift_day: dict | None, resolved_logs: list, d: date_type) -> dict:
    """Extra keys of a production employee's row once the shift-table rules judge the day (nothing for anybody else):
    the shifts / late / early the day record carries, the rule applied, and whether the closing punch is on the next
    calendar date."""
    if shift_day is None:
        return {}
    out = {
        "shiftsEarned": float(shift_day.get("shifts_earned") or 0),
        "isLate": bool(shift_day.get("is_late")),
        "isEarlyOut": bool(shift_day.get("early_leave")),
        "ruleGroup": shift_day.get("rule_group"),
        "ruleNote": shift_day.get("rule_note"),
        "lastPunchNextDay": bool(len(resolved_logs) > 1 and resolved_logs[-1].date > d),
    }
    return out


@api_view(["GET"])
@require_hr
def attendance_daily(request: Request) -> Response:
    d = _parse_date(request.query_params.get("date"))
    emp_type = request.query_params.get("employmentType")

    # Bulk-fetch all data for this date in 3 queries
    logs = list(
        AttendanceLog.objects.filter(date=d).order_by("employee_id", "punch_time")
    )
    logs_by_emp: dict[int, list] = defaultdict(list)
    for log in logs:
        logs_by_emp[log.employee_id].append(log)

    manual_by_emp = {
        a.employee_id: a
        for a in Attendance.objects.filter(date=str(d))
    }

    leave_emp_ids = _leave_ids(d)

    qs = Employee.objects.filter(status="active").select_related("department", "designation")
    qs = scope_to_branch(qs, request)
    if emp_type:
        qs = qs.filter(employment_type=emp_type)
    employees = list(qs)

    # A paid birthday leave / a relaxation HR assigned counts the day whatever the punches say (see the helper).
    comp_recs = _daily_compensation_records(settings_for(request), d, employees, logs_by_emp, leave_emp_ids)

    # Production, once the shift-table rules judge this date: the day is the SHIFT day (a night worker's 05:30 closing
    # punch is shown on the day the night began, and is no arrival on the day it was made), and the row carries the
    # shifts / late / early the day record and payroll use. One extra punch query for the whole roster.
    prod_ruleset, prod_days = _production_roster_days(
        [e.id for e in employees if e.employment_type == "production"], d,
    )

    # Additive (2026-11-06): every punch of the day with its source, and the day's leave / Casual Leave / On-Duty state.
    # A fixed handful of queries for the whole roster (On-Duty punches held for HR, leave, Casual Leave, On-Duty); the
    # keys below never change `status` or any other existing key.
    held = _held_verifications(None, d, d)
    leave_by_emp, cl_by_emp, od_by_emp = _day_leave_facts(d, [e.id for e in employees])
    # TODAY while a shift is still running (day_progress.py): the stored day is provisional, shown as "In progress".
    # One query, and only on today (no other day can be provisional any more).
    provisional_by_emp = (
        dict(
            AttendanceDayRecord.objects.filter(
                date=d, employee_id__in=[e.id for e in employees], provisional_until__isnull=False,
            ).values_list("employee_id", "provisional_until")
        )
        if d >= ist_today()
        else {}
    )

    results = []
    for emp in employees:
        emp_logs = logs_by_emp.get(emp.id, [])
        raw_logs = None
        manual = manual_by_emp.get(emp.id)
        shift_day = None
        if prod_ruleset is not None and emp.id in prod_days:
            resolved = prod_days[emp.id]
            raw_logs = emp_logs
            emp_logs = [log for _secs, log in resolved]
            shift_day = (
                psr.evaluate_day(prod_ruleset, d, [secs for secs, _log in resolved], emp.id) if resolved else None
            )

        if emp_logs:
            from .attendance_final import _resolve_primary_source
            # First/last punch of the day by time position, not by
            # filtering for a stored "IN"/"OUT" type -biometric devices
            # often record every punch as "IN", which would silently blank
            # out last_out on those days if this filtered by type instead.
            first_in = emp_logs[0]
            last_out = emp_logs[-1] if len(emp_logs) > 1 else None
            status = "present"
            # Biometric wins whenever it contributed anything that day —
            # not just "whichever punch happens to be first in the list".
            source = _resolve_primary_source(emp_logs)
        elif manual and manual.present:
            first_in = None
            last_out = None
            status = "manual"
            source = "manual"
        elif emp.id in leave_emp_ids:
            first_in = None
            last_out = None
            status = "on_leave"
            source = None
        else:
            first_in = None
            last_out = None
            status = "absent"
            source = None

        comp_rec = comp_recs.get(emp.id)
        if comp_rec is not None and status == "absent":
            # counted by compensation although nobody punched (paid birthday leave / relaxation): not an absence
            status = "on_leave"

        results.append({
            "employeeId": emp.id,
            "employeeCode": emp.employee_code,
            "employeeName": f"{emp.first_name} {emp.last_name}",
            "department": emp.department.name if emp.department else None,
            "designation": emp.designation.title if emp.designation else None,
            "employmentType": emp.employment_type,
            "status": status,
            "firstPunch": first_in.punch_time.strftime("%H:%M") if first_in else None,
            "lastPunch": last_out.punch_time.strftime("%H:%M") if last_out else None,
            "source": source,
            "sourceLabel": source_label(source) if source else None,
            "totalPunches": len(emp_logs),
            **compensation_marker_json(comp_rec),
            **_shift_day_fields(shift_day, emp_logs, d),
            "punches": _display_punches(d, emp_logs, raw_logs, held.get((emp.id, d), ())),
            **_leave_state_fields(leave_by_emp.get(emp.id), cl_by_emp.get(emp.id), od_by_emp.get(emp.id)),
            **progress_fields({"provisional_until": provisional_by_emp.get(emp.id)}),
        })

    return Response(results)


# ── Monthly trend ─────────────────────────────────────────────────────────────

@api_view(["GET"])
@require_hr
def attendance_monthly_trend(request: Request) -> Response:
    year = int(request.query_params.get("year", _today().year))
    month = int(request.query_params.get("month", _today().month))
    emp_type = request.query_params.get("employmentType")

    branch_id = get_branch_scope(request)
    emp_qs = Employee.objects.filter(status="active")
    if branch_id is not None:
        emp_qs = emp_qs.filter(branch_id=branch_id)
    if emp_type:
        emp_qs = emp_qs.filter(employment_type=emp_type)
    total = emp_qs.count()
    type_ids = set(emp_qs.values_list("id", flat=True)) if (emp_type or branch_id is not None) else None

    log_qs = AttendanceLog.objects.filter(date__year=year, date__month=month)
    if type_ids is not None:
        log_qs = log_qs.filter(employee_id__in=type_ids)
    bio_daily = {
        str(row["date"]): row["cnt"]
        for row in log_qs.values("date").annotate(cnt=Count("employee_id", distinct=True))
    }

    prefix = f"{year}-{str(month).zfill(2)}"
    manual_daily: dict[str, int] = defaultdict(int)
    manual_qs = Attendance.objects.filter(date__startswith=prefix, present=True)
    if type_ids is not None:
        manual_qs = manual_qs.filter(employee_id__in=type_ids)
    for a in manual_qs:
        manual_daily[a.date] += 1

    days_in_month = calendar.monthrange(year, month)[1]
    today_str = str(_today())
    result = []
    for day in range(1, days_in_month + 1):
        d_str = f"{year}-{str(month).zfill(2)}-{str(day).zfill(2)}"
        if d_str > today_str:
            break
        present = max(bio_daily.get(d_str, 0), manual_daily.get(d_str, 0))
        result.append({
            "date": d_str,
            "day": day,
            "label": str(day),
            "present": present,
            "absent": max(0, total - present),
        })

    return Response(result)


# ── Employee attendance history ───────────────────────────────────────────────

def employee_history_days(emp, year: int, month: int, day_records: dict, only_day: date_type | None = None) -> list[dict]:
    """The per-day rows (`records`) of GET /api/attendance/employee/<pk> for `emp`'s month, built in ONE place so the
    employee's own calendar and the HOD Employee Monitor (hod_monitor.py, 2026-11-30) can never differ.

    `day_records` = {date: AttendanceDayRecord} of the month's elapsed days, as compute_month_records returns them (the
    verdicts: status, late, half shift, shifts earned ...); everything else here is display (punches, leave type, holiday
    kind, HR edits). `only_day` builds just that one day's row (the monitor's day sheet) - every lookup stays month-wide,
    so the row is exactly the one the month's calendar shows. Nothing here writes."""
    from .attendance_final import day_calendar_facts, day_kind_json

    pk = emp.id
    today = ist_today()
    _, days_in_month = calendar.monthrange(year, month)

    # Punch logs for the month -display only now; status/late/half-shift
    # all come from day_records above, not from re-deriving punches here.
    logs_qs = AttendanceLog.objects.filter(
        employee_id=pk, date__year=year, date__month=month,
    ).order_by("date", "punch_time")
    by_date: dict[str, list] = defaultdict(list)
    raw_logs: dict = defaultdict(list)  # date -> AttendanceLog rows, for allPunches below
    for log in logs_qs:
        raw_logs[log.date].append(log)
        date_key = str(log.date)
        position = len(by_date[date_key])
        by_date[date_key].append({
            "time": log.punch_time.strftime("%H:%M"),
            "type": "IN" if position % 2 == 0 else "OUT",
            "source": log.source,
            "sourceLabel": source_label(log.source),
        })
    # Production, once the shift-table rules judge a date: its punches are the SHIFT day's (the night's closing punch sits
    # on the day the night began, marked nextDay) and the closing punch is not listed again on the date it was made.
    _prod_rules, prod_days = _production_shift_days(emp, date_type(year, month, 1), date_type(year, month, days_in_month))
    for shift_date, resolved in prod_days.items():
        by_date[str(shift_date)] = _shift_day_punch_dicts(resolved, shift_date)

    # Manual attendance records -display only (notes/hours worked)
    prefix = f"{year}-{str(month).zfill(2)}"
    manual_by_date = {str(a.date): a for a in Attendance.objects.filter(employee_id=pk, date__startswith=prefix)}

    # Leave type per date -compute_day_record only exposes status=on_leave,
    # not which leave type, so that's still resolved separately for display.
    leave_dates: dict[str, str] = {}
    for leave in LeaveRequest.objects.filter(employee_id=pk, status="approved"):
        try:
            start = date_type.fromisoformat(str(leave.start_date))
            end   = date_type.fromisoformat(str(leave.end_date))
            cur   = start
            while cur <= end:
                if cur.year == year and cur.month == month:
                    leave_dates[cur.isoformat()] = leave.type
                cur += timedelta(days=1)
        except Exception:
            pass

    # Every punch of each day with its source, for the apps' day sheet (2026-11-24, additive: the four-punch judgement
    # above is untouched): the counted attendance punches (biometric, Office Geo Punch, approved On-Duty / Missing Punch,
    # HR entries ...), the On-Duty punches still waiting for HR (or turned down) and the On-Duty OVERTIME punches, which
    # are never attendance. Same helpers as the HR portal's every-punch view (_display_punches).
    month_from, month_to = date_type(year, month, 1), date_type(year, month, days_in_month)
    held = _held_verifications([emp.id], month_from, month_to)
    ot_by_date: dict = defaultdict(list)
    from .models import OnDutyOvertimePunch

    for ot in OnDutyOvertimePunch.objects.filter(
        employee=emp, punch_date__gte=month_from, punch_date__lte=month_to,
    ).exclude(status=OnDutyOvertimePunch.STATUS_REJECTED).order_by("punch_date", "punch_time", "id"):
        ot_by_date[ot.punch_date].append(ot)

    def all_punches_of(d: date_type) -> list[dict]:
        verifications = held.get((emp.id, d), ())
        if d in prod_days:
            rows = _display_punches(d, [log for _secs, log in prod_days[d]], raw_logs.get(d, []), verifications)
        else:
            rows = _display_punches(d, raw_logs.get(d, []), None, verifications)
        for ot in ot_by_date.get(d, ()):
            rows.append({
                "date": ot.punch_date.isoformat(),
                "time": ot.punch_time.strftime("%H:%M:%S"),
                "type": "OT",
                "source": "on_duty_ot",
                "sourceLabel": f"OT Punch {ot.sequence}",
                "counted": False,
                "verification": ot.status,
            })
        rows.sort(key=lambda r: (r["date"], r["time"]))
        for r in rows:
            r["kind"] = punch_kind(r.get("source"))
            r.setdefault("counted", True)
        return rows

    holidays_by_date, casual_dates = day_calendar_facts(emp, year, month)
    # "HR edited this day" (2026-11-02): the day's latest HR attendance edit and where its approval stands -the apps show a
    # "!" for any, and colour the day when status == "applied" (hr_edit_marks.py). null on a day HR never edited.
    from .hr_edit_marks import hr_edit_map
    hr_edits = hr_edit_map(emp, date_type(year, month, 1), date_type(year, month, days_in_month))
    # The calendar's On-Duty colour and each day's number of requests (2026-12-02, additive; employee_day_detail.py, the
    # same lookups GET /api/employee/attendance/day lists): one query per request source for the whole month.
    from .employee_day_detail import month_marks
    marks = month_marks(emp, month_from, month_to)

    records = []
    for day in (range(only_day.day, only_day.day + 1) if only_day else range(1, days_in_month + 1)):
        cur_date = date_type(year, month, day)
        date_str = cur_date.isoformat()
        is_future = cur_date > today

        punches = by_date.get(date_str, [])
        manual  = manual_by_date.get(date_str)
        rec     = day_records.get(cur_date)

        if is_future:
            status = "future"
        elif rec is not None:
            status = rec.status
        else:
            status = "absent"

        first_in = rec.first_punch.strftime("%H:%M") if rec and rec.first_punch else (punches[0]["time"] if punches else None)
        last_out = rec.last_punch.strftime("%H:%M") if rec and rec.last_punch else (punches[-1]["time"] if len(punches) > 1 else None)

        records.append({
            "date":         date_str,
            "day":          cur_date.strftime("%a"),
            "status":       status,
            "isLate":       bool(rec.is_late) if rec else False,
            "isEarlyOut":   bool(rec.early_leave) if rec else False,
            **penalty_early_out_json(rec),
            # Plain-language account of WHY the day was flagged (the exact deadline and how it was built).
            "lateReason":   (rec.late_reason if rec else None),
            "arrivalZone":  ((rec.arrival_zone or None) if rec else None),
            "isHalfShift":  bool(rec.is_half_shift) if rec else False,
            **permission_flags_json(rec),
            "permissionAfternoon":  bool(rec.permission_afternoon) if rec else False,
            "permissionAfternoonWithRequest": bool(rec.permission_afternoon_with_request) if rec else False,
            "isCompensationDay": bool(rec.is_compensation_day) if rec else False,
            "isHalfDayLeave": bool(rec.is_half_day_leave) if rec else False,
            # Additive: what kind of day it is (declared holiday / Sunday off) and approved Casual Leave -the
            # employee calendar colours them apart. Sent for future days too, so upcoming holidays show.
            **day_kind_json(emp, cur_date, holidays_by_date, casual_dates),
            "present":      status in ("present", "half_shift"),
            "firstPunch":   first_in,
            "lastPunch":    last_out,
            "totalPunches": len(punches) if cur_date in prod_days else (rec.total_punches if rec else len(punches)),
            "punches":      punches,
            # Every punch of the day with its source (see all_punches_of), and the shift the day earned (payroll's own
            # figure: 1.00 full, 0.50 half ...; null for a day still to come).
            "allPunches":   [] if is_future else all_punches_of(cur_date),
            "shiftsEarned": (float(rec.shifts_earned) if rec is not None and rec.shifts_earned is not None else None)
                            if not is_future else None,
            "leaveType":    leave_dates.get(date_str),
            "hoursWorked":  str(manual.hours_worked) if manual and manual.hours_worked else None,
            "source":       (punches[0]["source"] if punches else ("manual" if manual else None)),
            "sourceLabel":  (rec.primary_source if rec and rec.primary_source else None) or (source_label(punches[0]["source"]) if punches else None),
            "notes":        manual.notes if manual else None,
            "hrEdit":       hr_edits.get(cur_date),
            # TODAY while the shift is still running: "In progress", left out of the summary until it is final
            **progress_fields(rec),
            # 2026-12-02: the day's latest On-Duty session that is not rejected ({sessionId, status, statusLabel,
            # destination} | null) and how many requests are tied to the day, any status (0 when none)
            "onDuty":       marks.get(cur_date, {}).get("onDuty"),
            "requestCount": marks.get(cur_date, {}).get("requestCount", 0),
        })
    return records


@api_view(["GET"])
@require_auth
def attendance_employee_history(request: Request, pk: int) -> Response:
    # Employees can only view their own attendance
    token_emp_id = get_token_employee_id(request)
    if token_emp_id and token_emp_id != pk:
        return Response({"error": "Access denied"}, status=403)
    emp = scope_to_branch(Employee.objects, request).select_related("department", "designation").filter(pk=pk).first()
    if not emp:
        return Response({"error": "Employee not found"}, status=404)

    from .attendance_breakdown import working_days_breakdown
    from .attendance_final import compute_month_records, month_summary_from_records

    today = ist_today()
    month = int(request.query_params.get("month") or today.month)
    year  = int(request.query_params.get("year")  or today.year)
    calendar.monthrange(year, month)  # an impossible month fails here, before anything is computed (as it always did)

    # The exact same day-by-day engine payroll and the HR portal's
    # Attendance Search page use (compute_day_record / compute_month_records
    # in attendance_final.py) -so Present / Half Shift / Late can never
    # disagree between HRMS and this endpoint (which both the mobile app and
    # this page's own Employee Detail dialog consume). Previously this view
    # ran its own simplified inline classification that never produced
    # "half_shift" at all and used a plain grace-period late check instead
    # of the shift punctuality-window rule -the root cause of Half Shift /
    # Late looking wrong on mobile compared to the HR portal.
    day_records = {r.date: r for r in compute_month_records(emp, year, month)}
    # Every day's row (employee_history_days: shared with the HOD Employee Monitor, hod_monitor.py).
    records = employee_history_days(emp, year, month, day_records)

    summary = month_summary_from_records(list(day_records.values()))

    return Response({
        "employee": {
            "id":             emp.id,
            "code":           emp.employee_code,
            "name":           f"{emp.first_name} {emp.last_name}",
            "department":     emp.department.name if emp.department else None,
            "designation":    emp.designation.title if emp.designation else None,
            "employmentType": emp.employment_type,
        },
        "month": month,
        "year":  year,
        "summary": {
            # workingDays = elapsed days this month minus holidays (see
            # month_summary_from_records) -the denominator the employee
            # apps show alongside Present/Absent/Leave so the figures are
            # readable as "X of Y" rather than bare counts.
            "workingDays": summary["workingDays"],
            "present":   summary["present"],
            "halfShift": summary["halfShift"],
            "absent":    summary["absent"],
            "onLeave":   summary["onLeave"],
            "late":      summary["late"],
        },
        # "Was present in some form" -full + half shift days combined,
        # matching this field's pre-existing meaning (used for the HR
        # portal's attendance-rate %), now with Half Shift correctly
        # counted in it instead of silently missing.
        "totalPresent": summary["present"] + summary["halfShift"],
        "totalAbsent":  summary["absent"],
        "records": records,
        # Working Days Breakdown (2026-11-30, additive; attendance_breakdown.py): from the day records computed above.
        "breakdown": working_days_breakdown(emp, year, month, list(day_records.values()), today=today),
    })


# ── Every punch of one employee's month (Staff / Production Attendance: employee search) ────────────────────────────

def _month_param(request: Request) -> tuple[int, int] | None:
    today = ist_today()
    try:
        month = int(request.query_params.get("month") or today.month)
        year = int(request.query_params.get("year") or today.year)
    except (TypeError, ValueError):
        return None
    if not (1 <= month <= 12 and 2000 <= year <= 2100):
        return None
    return year, month


@api_view(["GET"])
@require_hr
def attendance_employee_punches(request: Request) -> Response:
    """
    GET /api/attendance/employee-punches?code=<employee code>|employeeId=<id>&month=&year=

    Every punch of one employee's month, day by day, with its source (see _display_punches): biometric (device, ADMS,
    connector, Excel import), Office Geo Punch, approved On-Duty and Missing Punch, HR entries, Punch View edits, Auto
    Attendance, plus On-Duty punches still waiting for HR (or turned down), which are not attendance punches yet. A
    production day the shift-table rules judge is the SHIFT day: a night's closing punch made after midnight is listed on
    the day the night began, with its own date and nextDay: true. Read only, branch-scoped, and a fixed number of queries
    whatever the number of days.
    """
    parsed = _month_param(request)
    if parsed is None:
        return Response({"error": "Invalid month / year"}, status=400)
    year, month = parsed
    qs = scope_to_branch(Employee.objects, request).defer("photo_url")
    emp_id = request.query_params.get("employeeId")
    code = (request.query_params.get("code") or "").strip()
    if emp_id:
        try:
            emp = qs.filter(pk=int(emp_id)).first()
        except (TypeError, ValueError):
            emp = None
    elif code:
        emp = qs.filter(employee_code__iexact=code).first()
    else:
        return Response({"error": "code or employeeId is required"}, status=400)
    if not emp:
        return Response({"error": "Employee not found"}, status=404)

    d_from = date_type(year, month, 1)
    d_to = date_type(year, month, calendar.monthrange(year, month)[1])
    logs_by_date: dict = defaultdict(list)
    for log in AttendanceLog.objects.filter(employee=emp, date__gte=d_from, date__lte=d_to).order_by(
        "date", "punch_time", "id"
    ):
        logs_by_date[log.date].append(log)
    _prod_rules, prod_days = _production_shift_days(emp, d_from, d_to)
    held = _held_verifications([emp.id], d_from, d_to)

    days = []
    by_source: dict[str, dict] = {}
    total = counted_total = 0
    day = d_from
    while day <= d_to:
        raw = logs_by_date.get(day, [])
        verifications = held.get((emp.id, day), ())
        if day in prod_days:
            punches = _display_punches(day, [log for _secs, log in prod_days[day]], raw, verifications)
        else:
            punches = _display_punches(day, raw, None, verifications)
        if punches:
            days.append({"date": day.isoformat(), "shiftDay": day in prod_days, "punches": punches})
            for p in punches:
                total += 1
                counted_total += p.get("counted", True) is not False
                slot = by_source.setdefault(p["sourceLabel"], {"label": p["sourceLabel"], "count": 0})
                slot["count"] += 1
        day += timedelta(days=1)

    return Response({
        "employee": {
            "id": emp.id,
            "code": emp.employee_code,
            "name": f"{emp.first_name} {emp.last_name}",
            "employmentType": emp.employment_type,
        },
        "month": month,
        "year": year,
        "days": days,
        "totalPunches": total,
        "countedPunches": counted_total,
        "sources": sorted(by_source.values(), key=lambda s: (-s["count"], s["label"])),
    })


# ── Monthly report per employee (Staff / Production Attendance: Export) ──────────────────────────────────────────────

@api_view(["GET"])
@require_hr
def attendance_monthly_summary(request: Request) -> Response:
    """
    GET /api/attendance/monthly-summary?year=&month=[&employmentType=staff|production]

    One row per active employee (branch-scoped) for the month up to today: present, half day, absent, on leave, Casual
    Leave, On-Duty and late days - the monthly report the Staff / Production Attendance page exports as Excel / PDF. The
    day verdicts are the attendance engine's own (compute_month_records with one shared compensation prefetch, exactly as
    the Report Log summary reads them; like every attendance page, the engine keeps its stored day records current while
    it reads). Casual Leave = approved Casual Leave days (a half day = 0.5) and On-Duty = days an On-Duty request HR
    approved covers, both up to today and both also counted in Present when the engine paid the day as present.
    Nothing else is written.
    """
    from .attendance_final import compensation_prefetch_for_range, compute_month_records, month_summary_from_records
    from .models import CasualLeaveRequest
    from .payroll_calendar import ON_DUTY_APPROVED_STATES, on_duty_states_by_employee

    parsed = _month_param(request)
    if parsed is None:
        return Response({"error": "Invalid month / year"}, status=400)
    year, month = parsed
    emp_type = request.query_params.get("employmentType")
    if emp_type not in (None, "", "staff", "production"):
        return Response({"error": "employmentType must be staff or production"}, status=400)

    settings = settings_for(request)
    m_start = date_type(year, month, 1)
    m_end = date_type(year, month, calendar.monthrange(year, month)[1])
    as_of = min(m_end, ist_today())

    qs = (
        scope_to_branch(Employee.objects, request)
        .filter(status="active")
        .select_related("department", "designation")
        .defer("photo_url")
        .order_by("department__name", "employee_code")
    )
    if emp_type:
        qs = qs.filter(employment_type=emp_type)
    employees = list(qs)
    ids = [e.id for e in employees]

    cl_days: dict[int, float] = defaultdict(float)
    od_days: dict[int, int] = defaultdict(int)
    if as_of >= m_start:
        for row in CasualLeaveRequest.objects.filter(
            employee_id__in=ids, status="approved", date__gte=m_start, date__lte=as_of
        ).values("employee_id", "portion"):
            cl_days[row["employee_id"]] += 1.0 if row["portion"] in (None, "", "full") else 0.5
        for emp_id, states in on_duty_states_by_employee(ids, m_start, as_of).items():
            od_days[emp_id] = sum(1 for s in states.values() if s["state"] in ON_DUTY_APPROVED_STATES)

    comp_prefetch = compensation_prefetch_for_range(settings, m_start, m_end)
    rows = []
    for emp in employees:
        records = compute_month_records(emp, year, month, settings, comp_prefetch=comp_prefetch)
        s = month_summary_from_records(records)
        rows.append({
            "employeeId": emp.id,
            "employeeCode": emp.employee_code,
            "employeeName": f"{emp.first_name} {emp.last_name}",
            "department": emp.department.name if emp.department_id and emp.department else None,
            "designation": emp.designation.title if emp.designation_id and emp.designation else None,
            "employmentType": emp.employment_type,
            "workingDays": s["workingDays"],
            "present": s["present"],
            "halfDay": s["halfShift"],
            "absent": s["absent"],
            "onLeave": s["onLeave"],
            "cl": cl_days.get(emp.id, 0.0),
            "onDuty": od_days.get(emp.id, 0),
            "late": s["late"],
            "earlyOut": sum(1 for r in records if r.early_leave),
            "penaltyEarlyOut": sum(1 for r in records if getattr(r, "penalty_early_out", False)),
            "holidays": s["holidays"],
            "effectiveDays": float(Decimal(s["effectiveDays"])),
            "totalShifts": float(Decimal(s["totalShifts"])),
        })

    return Response({
        "year": year,
        "month": month,
        "employmentType": emp_type or None,
        "asOf": as_of.isoformat(),
        "rows": rows,
    })


# ── Biometric device webhook (AiFace-Mars) ────────────────────────────────────

@api_view(["POST"])
def biometric_punch(request: Request) -> Response:
    """
    AiFace-Mars pushes attendance via HTTP POST to this endpoint.

    Headers:
      X-Device-Key: <BIOMETRIC_API_KEY>

    Body (JSON):
      personId   : employee_code or employee ID stored on device
      time       : ISO-8601 datetime or Unix timestamp
      eventType  : 0=check-in (default), 1=check-out
      devSN      : device serial number (optional)
    """
    from django.conf import settings
    api_key = request.headers.get("X-Device-Key") or request.data.get("apiKey")
    expected = settings.BIOMETRIC_API_KEY
    if not expected:
        return Response({"error": "BIOMETRIC_API_KEY is not configured on the server"}, status=500)
    if api_key != expected:
        return Response({"error": "Unauthorized"}, status=401)

    data = request.data
    person_id = data.get("personId") or data.get("employeeCode")
    punch_time_raw = data.get("time") or data.get("punchTime")
    event_type = data.get("eventType", 0)
    device_sn = data.get("devSN") or data.get("deviceId", "")

    if not person_id or not punch_time_raw:
        # This endpoint has never actually received a push from real device
        # firmware -the payload shape below is from documentation, not a
        # verified sample. Logging the raw body here means the first real
        # mismatch tells us exactly what to fix instead of a bare 400 with
        # no forensic trail (the device itself won't show this anywhere).
        logger.warning("biometric_punch: missing personId/time -raw body: %r", request.data)
        return Response({"error": "personId and time are required"}, status=400)

    # Employee Code ONLY -the code enrolled on the device IS the Employee
    # Code in this company, always. This used to also fall back to the
    # internal database row id, which could silently attribute a punch to a
    # completely different person whenever a code happened to collide with
    # another employee's row id (e.g. code "73" vs db id 73). Never again.
    #
    # A contract worker's device user id (Employees -> Contractor Employees) is
    # checked FIRST: it is recorded as a contract punch, never as an employee's.
    from .contract_workforce.ingest import contract_ids

    contract = contract_ids([person_id])
    emp = None
    if not contract:
        emp = Employee.objects.filter(employee_code=str(person_id).strip()).first()
        if not emp:
            return Response({"error": f"Employee '{person_id}' not found"}, status=404)

    try:
        if isinstance(punch_time_raw, (int, float)):
            from datetime import timezone
            dt = datetime.fromtimestamp(punch_time_raw, tz=timezone.utc).astimezone()
        else:
            dt = datetime.fromisoformat(str(punch_time_raw).replace("Z", "+00:00"))
    except (ValueError, TypeError):
        logger.warning("biometric_punch: unparsable time %r -raw body: %r", punch_time_raw, request.data)
        return Response({"error": "Invalid time format. Use ISO-8601 or Unix timestamp."}, status=400)

    if contract:
        from .contract_workforce.ingest import record_punches

        when = dt.time().replace(microsecond=0)
        recorded = record_punches(
            [(next(iter(contract.values())), dt.date(), when)], source="push", device_serial=str(device_sn or "")
        )
        return Response({
            "ok": True,
            "contractWorker": True,
            "recorded": recorded["recorded"] == 1,
            "punchTime": when.strftime("%H:%M:%S"),
            "date": str(dt.date()),
        }, status=201)

    from .device_punch_rules import accepts, device_id_for_serial, device_rules

    if not accepts(device_rules([emp.pk]), emp.pk, device_id_for_serial(str(device_sn))):
        # limited to other devices (Device Control): the same code on another unit's device is somebody else
        return Response({"ok": True, "ignored": "device_not_allowed_for_employee"}, status=200)

    punch_date = dt.date()
    punch_time = dt.time().replace(microsecond=0)
    punch_type = (
        AttendanceLog.PUNCH_OUT
        if str(event_type) in ("1", "OUT", "check-out")
        else AttendanceLog.PUNCH_IN
    )

    log = AttendanceLog.objects.create(
        employee=emp,
        date=punch_date,
        punch_time=punch_time,
        punch_type=punch_type,
        source=f"biometric:{device_sn}" if device_sn else "biometric",
    )

    # Keep Attendance summary record in sync
    Attendance.objects.update_or_create(
        employee=emp,
        date=str(punch_date),
        defaults={"present": True},
    )
    # and the stored day judged again with this punch (attendance_refresh.py)
    from .attendance_refresh import refresh_after_punches

    refresh_after_punches([(emp.pk, punch_date)])

    return Response({
        "ok": True,
        "logId": log.id,
        "employee": f"{emp.first_name} {emp.last_name}",
        "punchType": punch_type,
        "punchTime": punch_time.strftime("%H:%M:%S"),
        "date": str(punch_date),
    }, status=201)


# ── Manual attendance entry ───────────────────────────────────────────────────

@api_view(["POST"])
@require_hr
def manual_attendance(request: Request) -> Response:
    """
    HR manually adds attendance for an employee (e.g. after CCTV verification).
    Creates an AttendanceLog entry with source='manual'.
    """
    data = request.data
    emp_id = data.get("employeeId")
    date_str = data.get("date")
    punch_time_str = data.get("punchTime")
    punch_type = str(data.get("punchType", "IN")).upper()
    notes = data.get("notes", "")
    hours_worked = data.get("hoursWorked")

    if not emp_id or not date_str:
        return Response({"error": "employeeId and date are required"}, status=400)

    try:
        # Scoped: this writes attendance, which feeds payroll. Unscoped, a
        # branch user could post a day for another branch's employee.
        emp = scope_to_branch(Employee.objects, request).get(pk=emp_id)
    except Employee.DoesNotExist:
        return Response({"error": "Employee not found"}, status=404)

    try:
        d = date_type.fromisoformat(date_str)
    except (ValueError, TypeError):
        return Response({"error": "Invalid date format"}, status=400)

    log = None
    if punch_time_str:
        try:
            h, m = punch_time_str.split(":")
            pt = time_type(int(h), int(m))
        except (ValueError, TypeError, AttributeError):
            return Response({"error": "Invalid punchTime format. Use HH:MM"}, status=400)

        log = AttendanceLog.objects.create(
            employee=emp,
            date=d,
            punch_time=pt,
            punch_type=punch_type,
            source="manual",
        )

    att, _ = Attendance.objects.update_or_create(
        employee=emp,
        date=date_str,
        defaults={
            "present": True,
            "hours_worked": hours_worked,
            "notes": notes,
        },
    )
    # the stored day judged again with this entry (attendance_refresh.py)
    from .attendance_refresh import refresh_after_punches

    refresh_after_punches([(emp.pk, d)])

    return Response({
        "ok": True,
        "attendanceId": att.id,
        "logId": log.id if log else None,
        "employee": f"{emp.first_name} {emp.last_name}",
        "date": str(d),
    }, status=201)


@api_view(["GET"])
@require_auth
def attendance_sync_status(request: Request) -> Response:
    """
    GET /api/attendance/sync-status -employee-facing.

    Tells the employee apps whether today's attendance might still be
    incomplete because biometric hasn't been synced yet. `pendingSync` is
    true only when BOTH: (1) today already has a punch from a non-biometric
    source (Geo Punch / On-Duty / HR Entry) for this employee, AND (2) no
    active biometric device has synced since midnight today -since a
    biometric-device-recorded punch for the same physical check-in could
    still be sitting unsynced on the device, which would change today's
    picture once HR runs Sync Biometric. Never flags a day with zero
    punches at all (nothing to be "incomplete" yet) or a day biometric has
    already contributed to.
    """
    from .models import BiometricDevice
    from .geo_attendance_views import _day_bounds_utc

    emp_id = get_token_employee_id(request)
    if not emp_id:
        return Response({"error": "Employee authentication required"}, status=403)

    today = _today()
    today_logs = list(AttendanceLog.objects.filter(employee_id=emp_id, date=today))
    has_non_biometric_punch = any(not l.source.startswith("biometric") for l in today_logs)
    has_biometric_punch = any(l.source.startswith("biometric") for l in today_logs)

    # IST day boundary, not a naive make_aware() -this server's clock is
    # IST but Django's TIME_ZONE is UTC, so a naive midnight would silently
    # anchor 5:30 hours off. See geo_attendance_views._day_bounds_utc, the
    # one already-correct helper for this in the codebase.
    today_start_utc, _today_end_utc = _day_bounds_utc(today)
    synced_today = BiometricDevice.objects.filter(
        is_active=True, last_synced_at__gte=today_start_utc,
    ).exists()

    pending_sync = has_non_biometric_punch and not has_biometric_punch and not synced_today
    return Response({"pendingSync": pending_sync})


# ── Biometric Sync ────────────────────────────────────────────────────────────
# Two device sources, both supported together:
#   • backend/.env (BIOMETRIC_DEVICE_IP/PORT/PASSWORD) -always works, unchanged
#   • Settings → Devices -any number of additional devices added from the UI

def _date_from_for_mode(mode: str):
    """mode: 'day' | 'week' | 'month' | 'all' -the only 4 sync ranges HR needs."""
    today = ist_today()
    if mode == "day":
        return today
    if mode == "week":
        return today - timedelta(days=7)
    if mode == "month":
        return today - timedelta(days=30)
    return None  # "all"


def _remember_sync_failure(target: dict, exc: Exception) -> None:
    """Keep why a pull from a device failed, so the Biometric Device Status page can show it after the toast is
    gone. Best effort: never lets bookkeeping hide the real error."""
    device = target.get("device")
    if device is None:
        return
    try:
        from django.utils import timezone

        device.last_sync_error = str(exc)[:1000]
        device.last_sync_error_at = timezone.now()
        device.save(update_fields=["last_sync_error", "last_sync_error_at"])
    except Exception:  # noqa: BLE001
        logger.exception("Could not record the sync failure of device %s", target.get("label"))


def run_biometric_sync(mode: str = "day", device_id=None) -> dict:
    """
    Run the biometric sync and return a merged summary dict.
    mode: "day" | "week" | "month" | "all"
    device_id: int (a specific Settings device), "env" (the .env-configured
               device), or "all"/None (the .env device + every enabled
               Settings device, merged).
    """
    from .biometric_sync import BiometricSyncError, get_sync_targets, pull_from_device
    from . import sync_progress
    from django.utils import timezone

    date_from = _date_from_for_mode(mode)

    try:
        targets = get_sync_targets(device_id)
    except BiometricSyncError as exc:
        return {"ok": False, "error": str(exc)}

    # Progress-tracking only (UI pipeline) -does not affect the sync itself.
    # Uses start() rather than try_begin(): the HTTP path already claimed the
    # slot before spawning its thread, and the management command / Auto Sync
    # rules run standalone where there's nothing to contend with.
    sync_progress.start(targets)

    total_created = 0
    not_found_ids: set = set()
    device_errors = []
    succeeded = 0
    suspicious_days = []

    for t in targets:
        if t.get("config_error"):
            device_errors.append(f"{t['label']}: {t['config_error']}")
            sync_progress.mark(t["label"], "failed")
            continue
        sync_progress.mark(t["label"], "syncing")
        try:
            result = pull_from_device(
                t["host"], t["port"], t["password"], date_from, device_label=t["label"],
                device_id=t["device"].pk if t.get("device") is not None else None,
            )
            total_created += result["created"]
            not_found_ids |= result["notFound"]
            suspicious_days.extend(result.get("suspiciousDays", []))
            succeeded += 1
            if t["device"] is not None:
                t["device"].last_synced_at = timezone.now()
                t["device"].last_reachable_at = t["device"].last_synced_at
                t["device"].last_sync_error = ""
                t["device"].save(update_fields=["last_synced_at", "last_reachable_at", "last_sync_error"])
            sync_progress.mark(t["label"], "completed")
        except BiometricSyncError as exc:
            device_errors.append(f"{t['label']}: {exc}")
            _remember_sync_failure(t, exc)
            sync_progress.mark(t["label"], "failed")
        except Exception as exc:
            logger.exception("Biometric sync failed for device %s", t["label"])
            device_errors.append(f"{t['label']}: {exc}")
            _remember_sync_failure(t, exc)
            sync_progress.mark(t["label"], "failed")

    sync_progress.finish()

    if succeeded == 0:
        return {"ok": False, "error": "; ".join(device_errors)}

    if suspicious_days:
        emp_ids = {d["employeeId"] for d in suspicious_days}
        names = {
            e.id: f"{e.first_name} {e.last_name}".strip()
            for e in Employee.objects.filter(id__in=emp_ids)
        }
        for d in suspicious_days:
            d["employeeName"] = names.get(d["employeeId"], "")

    return {
        "ok": True,
        "created": total_created,
        "syncedAt": datetime.utcnow().isoformat() + "Z",
        "unmatchedDeviceIds": sorted(not_found_ids),
        "deviceErrors": device_errors,
        # Days where one employee logged 6+ punches -almost always means the
        # biometric device has two different people sharing one Device User
        # ID. Employee-Code-only matching can't split them since the device
        # itself sends one identical id for both; this needs to be fixed by
        # re-enrolling the duplicate person under their own unique Device
        # User ID and remapping it in Settings → Devices.
        "suspiciousDays": suspicious_days,
    }


@api_view(["POST"])
@require_hr
def sync_biometric_api(request: Request) -> Response:
    mode = request.data.get("mode", "day")       # "day" | "week" | "month" | "all"
    device_id = request.data.get("deviceId")     # int | "env" | "all" | list[int] | None
    from . import sync_progress

    # The sync runs on a background thread and this request returns
    # immediately, rather than holding the connection open for the duration.
    #
    # This is not an optimisation -it's required for the app to stay up. A
    # full pull is genuinely slow (measured at ~290s for ~73k records), while
    # Gunicorn kills any request still running at its timeout (30s by
    # default). Run inline, the worker is killed mid-sync and restarted,
    # which presents as the whole backend freezing or dropping requests after
    # one button click. Off the request thread, neither the sync's duration
    # nor an unreachable device can take a worker down with it.
    #
    # The frontend polls /attendance/sync-biometric-progress for the live
    # pipeline and reads the final outcome from that snapshot's "result",
    # since this response can no longer carry it.
    # Claimed here, in the request thread, so two rapid clicks can't both
    # start a sync -see sync_progress.try_claim.
    if not sync_progress.try_claim():
        return Response(
            {"ok": True, "started": False, "message": "A sync is already running."},
            status=202,
        )

    def _run() -> None:
        from django.db import connection
        try:
            result = run_biometric_sync(mode, device_id)
            sync_progress.finish(result)
        except Exception as exc:  # noqa: BLE001 -a thread dying silently is worse
            logger.exception("Background biometric sync crashed")
            sync_progress.finish({"ok": False, "error": str(exc)})
        finally:
            # Threads get their own DB connection; without this they leak one
            # per sync until the pool is exhausted.
            connection.close()

    threading.Thread(target=_run, name="biometric-sync", daemon=True).start()
    return Response(
        {"ok": True, "started": True, "message": "Sync started."},
        status=202,
    )


@api_view(["GET"])
@require_hr
def sync_biometric_progress(request: Request) -> Response:
    """Poll target for the live Start → Device → Completed sync pipeline UI."""
    from . import sync_progress
    return Response(sync_progress.snapshot())


# ── Report Log ────────────────────────────────────────────────────────────────

def _assigned_shift_json(shift) -> dict | None:
    if not shift:
        return None
    return {
        "name": shift.name,
        "startTime": shift.start_time.strftime("%H:%M") if shift.start_time else None,
        "endTime": shift.end_time.strftime("%H:%M") if shift.end_time else None,
        "gracePeriodMinutes": shift.grace_period_minutes,
    }


def _full_day_row(emp, rec, shift, dsl, cl, perm, leave=None) -> dict:
    """
    One employee's full attendance picture for one day -used by the Report
    Log page's detail view. Built entirely from data the existing engines
    already compute (AttendanceDayRecord / DailyShiftLog / Casual Leave /
    Permission / Leave); nothing here recalculates anything.
    """
    if dsl:
        punch1 = dsl.punch1.strftime("%H:%M") if dsl.punch1 else None
        punch2 = dsl.punch2.strftime("%H:%M") if dsl.punch2 else None
        punch3 = dsl.punch3.strftime("%H:%M") if dsl.punch3 else None
        punch4 = dsl.punch4.strftime("%H:%M") if dsl.punch4 else None
        late_morning = dsl.late_morning
        late_return = dsl.late_return
        late_reason = dsl.late_reason
    else:
        punch1 = rec.first_punch.strftime("%H:%M") if rec.first_punch else None
        punch2 = punch3 = None
        punch4 = rec.last_punch.strftime("%H:%M") if rec.last_punch else None
        late_morning = rec.is_late
        late_return = False
        late_reason = rec.override_note if rec.is_late else None

    return {
        "employeeId": emp.id,
        "employeeCode": emp.employee_code,
        "employeeName": f"{emp.first_name} {emp.last_name}",
        "department": emp.department.name if emp.department else None,
        "designation": emp.designation.title if emp.designation else None,
        "date": str(rec.date),
        "assignedShift": _assigned_shift_json(shift),
        "punch1": punch1, "punch2": punch2, "punch3": punch3, "punch4": punch4,
        "totalPunches": rec.total_punches,
        "status": rec.status,  # present | half_shift | absent | on_leave | holiday
        "isLate": bool(rec.is_late),
        "isHalfShift": bool(rec.is_half_shift),
        "earlyLeave": bool(rec.early_leave),
        **penalty_early_out_json(rec),
        "shiftsCompleted": str(rec.shifts_earned),
        "lateMorning": bool(late_morning),
        "lateAfternoon": bool(rec.late_afternoon),
        "lateReturn": bool(late_return),
        "lateReason": late_reason,
        # Morning Late-In / Evening Early-Out: whether an approved, in-cap
        # Permission actually shifted today's effective boundary, or was
        # approved but excess (over PayrollSettings.permission_monthly_cap)
        # -see attendance_final.py. permissionAfternoon* is the untouched
        # strict-mode lunch-return axis's own auto-detected zone.
        **permission_flags_json(rec),
        "permissionAfternoon": bool(rec.permission_afternoon),
        "permissionAfternoonWithRequest": bool(rec.permission_afternoon_with_request),
        "isCompensationDay": bool(rec.is_compensation_day),
        "isHalfDayLeave": bool(rec.is_half_day_leave),
        "casualLeave": {"status": cl.status, "reason": cl.reason} if cl else None,
        "permission": (
            {
                "status": perm.status,
                "type": perm.type,
                "time": perm.permission_time.strftime("%H:%M") if perm.permission_time else None,
                "reason": perm.reason,
            }
            if perm else None
        ),
        "leave": (
            {"status": leave.status, "type": getattr(leave, "type", None), "reason": leave.reason}
            if leave else None
        ),
        "source": rec.source,
        **progress_fields(rec),
    }


def _month_summary_row(emp, summary: dict, cl_count: int, perm_count: int) -> dict:
    """
    One employee's aggregate attendance picture for a month -used by the
    Report Log page's summary view. Built entirely from
    month_summary_from_records() (attendance_final.py), the same monthly
    aggregation used elsewhere in the app -including onLeave, which is
    already correct here because compute_month_records() feeds
    compute_day_record() the real approved-leave date set for every day.
    """
    return {
        "employeeId": emp.id,
        "employeeCode": emp.employee_code,
        "employeeName": f"{emp.first_name} {emp.last_name}",
        "department": emp.department.name if emp.department else None,
        "designation": emp.designation.title if emp.designation else None,
        "totalDays": summary["totalDays"],
        "workingDays": summary["workingDays"],
        "effectiveDays": summary["effectiveDays"],
        "presentDays": summary["present"],
        "halfShiftDays": summary["halfShift"],
        "absentDays": summary["absent"],
        "onLeaveDays": summary["onLeave"],
        "casualLeaveCount": cl_count,
        "permissionCount": perm_count,
        "holidays": summary["holidays"],
        "lateCount": summary["late"],
        "totalShifts": summary["totalShifts"],
    }


# The unit label (HO, U-1 ...) now lives in unit_labels, shared with the unit-wise Salary Statement exports.
_unit_label = unit_label


def _late_timing(rec, shift) -> dict:
    """
    How late a day's first punch was, for the Report Log's Daily Late Report. `shift` is the employee's own shift for
    the day (None: no shift, so every figure is null). All times are local "HH:MM" and minutes are whole minutes
    (a punch counts as the minute it was made in, like every arrival check in the engine).

    * shiftStart / graceMinutes: the shift's own start and grace (also on rows that are not late).
    * lateDeadline: the effective on-time limit the arrival timeline judged the first punch against: start + grace, moved
      by a company-announced late-in or an OT allowance when one applied (the engine hands it back as
      `arrival_deadline_secs`; a manual row or a day with nothing judged falls back to start + grace). An approved in-cap
      Morning Late-In permission does not move this limit: it excuses the arrival instead, so such a day is never flagged
      late and carries no minutes.
    * minutesAfterStart: first punch minus shift start. minutesLate: first punch minus lateDeadline (after the grace),
      at least 1 for a day the engine flagged late. Both null for a day that is not late, has no punch or has no shift.
    """
    empty = {"shiftStart": None, "graceMinutes": None, "lateDeadline": None, "minutesAfterStart": None, "minutesLate": None}
    if shift is None or getattr(shift, "start_time", None) is None:
        return empty
    start_secs = shift.start_time.hour * 3600 + shift.start_time.minute * 60
    grace = max(0, int(shift.grace_period_minutes or 0))
    deadline_secs = getattr(rec, "arrival_deadline_secs", None)
    if deadline_secs is None:
        deadline_secs = start_secs + grace * 60
    out = {
        "shiftStart": f"{start_secs // 3600 % 24:02d}:{start_secs % 3600 // 60:02d}",
        "graceMinutes": grace,
        "lateDeadline": f"{deadline_secs // 3600 % 24:02d}:{deadline_secs % 3600 // 60:02d}",
        "minutesAfterStart": None,
        "minutesLate": None,
    }
    if rec.is_late and rec.first_punch is not None:
        first_min = rec.first_punch.hour * 60 + rec.first_punch.minute
        out["minutesAfterStart"] = max(0, first_min - start_secs // 60)
        out["minutesLate"] = max(1, first_min - deadline_secs // 60)
    return out


def _production_late_timing(rec, ruleset, d, employee_id) -> dict:
    """_late_timing for a production day judged by the shift-table rules: the group the day was judged against (the
    worker's special shift, else the default group the first punch picked), its start and the rules' grace; never the
    retired Production Shift template (its 15 min grace is not the rules' 5). Minutes as _late_timing."""
    empty = {"shiftStart": None, "graceMinutes": None, "lateDeadline": None, "minutesAfterStart": None, "minutesLate": None}
    if rec.first_punch is None:
        group = ruleset.special_group_for(employee_id, d)
        start_s = group.start_s if group is not None else None
    else:
        judged = psr.judge_day(ruleset, d, rec.first_punch, rec.last_punch, employee_id)
        start_s = psr.time_to_s(judged.start_time) if judged.group is not None else None
    if start_s is None:
        return empty
    grace = ruleset.grace_minutes
    deadline_s = start_s + grace * 60
    out = {
        "shiftStart": psr.hhmm(start_s),
        "graceMinutes": grace,
        "lateDeadline": psr.hhmm(deadline_s),
        "minutesAfterStart": None,
        "minutesLate": None,
    }
    if rec.is_late and rec.first_punch is not None:
        first_min = rec.first_punch.hour * 60 + rec.first_punch.minute
        out["minutesAfterStart"] = max(0, first_min - start_s // 60)
        out["minutesLate"] = max(1, first_min - deadline_s // 60)
    return out


def report_log_day_records(employees, d, settings, employment_type: str) -> tuple[dict, dict]:
    """
    The day engine's verdict for every employee in `employees` (all of `employment_type`) on day `d`:
    ({employee_id: AttendanceDayRecord}, context). The Report Log's bulk prefetch (punches, shift assignments,
    manual attendance, approved permissions, compensation and, for production, the shift rules) is read once for
    the whole roster, so a ~230-employee day stays a handful of queries. `context` carries what the Report Log's
    late columns also need (prod_rules_today, assignments_by_emp). Attendance Notify (attendance_notify_report.py)
    reads its Absent / On Leave / Permission / Compensation from here, so the two can never disagree.
    """
    from .attendance_final import (
        compensation_prefetch_for_day, compute_day_record, production_prefetch_for, production_prefetch_for_day,
    )
    from .models import AttendanceDayRecord, EmployeeShiftAssignment

    emp_ids = [e.id for e in employees]
    is_production = employment_type == Employee.EMPLOYMENT_TYPE_PRODUCTION
    prod_config = ProductionShiftConfig.get() if is_production else None
    prod_segments = list(ProductionShiftSegment.objects.filter(is_active=True)) if is_production else None
    # production night sessions: the whole roster's look-back punches in one query (nothing for staff)
    prod_pf = production_prefetch_for_day(emp_ids, d, prod_config) if is_production else None
    # the rules in force today judge production lateness, so the late columns show their group, not the old template
    prod_rules_today = psr.rules_for_day(prod_config, d) if is_production else None
    leave_ids_today = _leave_ids(d)
    half_day_leave_slots_today = _half_day_leave_slots(d)
    is_holiday_today = Holiday.objects.filter(date=d).exists()

    yesterday = d - timedelta(days=1)
    logs_by_emp_date: dict[int, dict] = {}
    for log in AttendanceLog.objects.filter(
        employee_id__in=emp_ids, date__gte=yesterday, date__lte=d,
    ).order_by("punch_time"):
        logs_by_emp_date.setdefault(log.employee_id, {}).setdefault(log.date, []).append(log)

    assignments_by_emp: dict[int, list] = {}
    for a in (
        EmployeeShiftAssignment.objects.filter(employee_id__in=emp_ids, effective_from__lte=d)
        .filter(Q(effective_to__isnull=True) | Q(effective_to__gte=yesterday))
        .select_related("shift")
    ):
        assignments_by_emp.setdefault(a.employee_id, []).append(a)

    existing_records_by_emp: dict[int, dict] = {}
    for r in AttendanceDayRecord.objects.filter(employee_id__in=emp_ids, date=d):
        existing_records_by_emp.setdefault(r.employee_id, {})[r.date] = r

    manual_present_by_emp: dict[int, set] = {}
    for emp_id in Attendance.objects.filter(
        employee_id__in=emp_ids, date=d.isoformat(), present=True,
    ).values_list("employee_id", flat=True):
        manual_present_by_emp.setdefault(emp_id, set()).add(d)

    permissions_by_emp: dict[int, dict] = {}
    for p in EmployeePermission.objects.filter(
        employee_id__in=emp_ids, date=d, status="approved",
    ).order_by("updated_at"):
        permissions_by_emp.setdefault(p.employee_id, {}).setdefault(p.date, []).append(p)

    comp_prefetch = compensation_prefetch_for_day(settings, d, emp_ids)

    records: dict = {}
    for emp in employees:
        emp_logs_by_date = logs_by_emp_date.get(emp.id, {})
        prefetch = {
            "assignments": assignments_by_emp.get(emp.id, []),
            "existing_day_records": existing_records_by_emp.get(emp.id, {}),
            "manual_attendance_dates": manual_present_by_emp.get(emp.id, set()),
            "night_logs_by_date": emp_logs_by_date,
            "approved_permissions_by_date": permissions_by_emp.get(emp.id, {}),
            **comp_prefetch,
            **(production_prefetch_for(prod_pf, emp.id) if is_production else {}),
        }
        rec = compute_day_record(
            emp, d,
            punch_logs=emp_logs_by_date.get(d, []),
            settings=settings,
            leave_dates={d} if emp.id in leave_ids_today else set(),
            holiday_dates={d} if is_holiday_today else set(),
            half_day_leave_dates={d: half_day_leave_slots_today[emp.id]} if emp.id in half_day_leave_slots_today else None,
            prod_config=prod_config,
            prod_segments=prod_segments,
            prefetch=prefetch,
        )
        records[emp.id] = rec
    return records, {"prod_rules_today": prod_rules_today, "assignments_by_emp": assignments_by_emp}


def _attendance_report_log_daily(
    request: Request, date_param: str, department_param, search_param, settings,
    employment_type: str = Employee.EMPLOYMENT_TYPE_STAFF,
) -> Response:
    """
    Report Log -> Daily Leave / Late Report: one row per active employee of `employment_type` (staff on the Report Log,
    production on the Production Report Log) for a single date, for HR to filter (Late/Permission, On Leave, Informed)
    and export. Mirrors attendance_company_summary's bulk-prefetch pattern
    (attendance_views.py) so a ~230-employee roster stays a handful of
    queries instead of one compute_day_record's worth of queries per
    employee, but keeps each employee's own row instead of collapsing to
    counts. Production days are judged by the production shift rules (config, segments, night look-back), exactly
    like attendance_company_summary does. View-only aside from compute_day_record's own normal persistence
    side effect (same as every other page that reads attendance).
    """
    from .shift_engine import _get_shift_for_date

    try:
        d = date_type.fromisoformat(date_param)
    except ValueError:
        return Response({"error": "Invalid date"}, status=400)

    emps_qs = (
        scope_to_branch(Employee.objects, request)
        .filter(status="active", employment_type=employment_type)
        .select_related("department", "designation", "branch")
        # Grouped by department for the Daily Leave and Late reports (unrelated modes on this
        # same endpoint keep their own first_name-only ordering); employees
        # with no department set sort last rather than first.
        .order_by(F("department__name").asc(nulls_last=True), "first_name")
    )
    if department_param:
        emps_qs = emps_qs.filter(department_id=department_param)
    if search_param:
        q = search_param.strip()
        emps_qs = emps_qs.filter(
            Q(employee_code__icontains=q) | Q(first_name__icontains=q) | Q(last_name__icontains=q)
        )
    employees = list(emps_qs)

    records, day_ctx = report_log_day_records(employees, d, settings, employment_type)
    prod_rules_today = day_ctx["prod_rules_today"]
    assignments_by_emp = day_ctx["assignments_by_emp"]

    rows = []
    for emp in employees:
        rec = records[emp.id]
        rows.append({
            "employeeId": emp.id,
            "employeeCode": emp.employee_code,
            "employeeName": f"{emp.first_name} {emp.last_name}",
            "department": emp.department.name if emp.department else None,
            "designation": emp.designation.title if emp.designation else None,
            # Additive fields for the Daily Late Report (old clients ignore them): the engine's own first punch
            # of the day as local "HH:MM" (punches are naive Tirupur wall-clock time, so no conversion) and the
            # unit block the employee belongs to.
            "firstPunch": rec.first_punch.strftime("%H:%M") if rec.first_punch else None,
            **(
                _production_late_timing(rec, prod_rules_today, d, emp.id)
                if prod_rules_today is not None and rec.source != "manual"
                else _late_timing(rec, _get_shift_for_date(emp, d, assignments=assignments_by_emp.get(emp.id, [])))
            ),
            "branchId": emp.branch_id,
            "branchName": emp.branch.name if emp.branch else None,
            "unitLabel": _unit_label(emp.branch),
            "status": rec.status,
            "isLate": bool(rec.is_late),
            "isEarlyOut": bool(rec.early_leave),
            **penalty_early_out_json(rec),
            "lateReason": rec.late_reason,
            "arrivalZone": rec.arrival_zone or None,
            "lateAfternoon": bool(rec.late_afternoon),
            **permission_flags_json(rec),
            "permissionAfternoon": bool(rec.permission_afternoon),
            "isCompensationDay": bool(rec.is_compensation_day),
            "isHalfDayLeave": bool(rec.is_half_day_leave),
            "isInformed": rec.is_informed,
            **progress_fields(rec),
        })

    return Response({"date": str(d), "rows": rows, "count": len(rows)})


@api_view(["GET"])
@require_hr
def attendance_report_log(request: Request) -> Response:
    """The Report Log (staff): see _attendance_report_log."""
    return _attendance_report_log(request, Employee.EMPLOYMENT_TYPE_STAFF)


@api_view(["GET"])
@require_hr
def attendance_production_report_log(request: Request) -> Response:
    """
    GET /api/attendance/production-report-log: the Production Report Log (owner 2026-11-16), the same three modes as
    the staff Report Log (summary, detail, daily) for production employees only. Its own address so a role can be
    given one page and not the other (permission_tree: attendance.production_report_log).
    """
    return _attendance_report_log(request, Employee.EMPLOYMENT_TYPE_PRODUCTION)


def _attendance_report_log(request: Request, employment_type: str) -> Response:
    """
    GET /api/attendance/report-log?month=7&year=2026[&department=3&search=ram]
        → summary mode: one aggregate row per active staff employee for that
          month, optionally narrowed to one department and/or an employee
          code/name search.

    GET /api/attendance/report-log?month=7&year=2026&employeeId=123
        → detail mode: one employee's full month, day by day -every punch
          slot, status, late/half-shift, Casual Leave, Permission, and Leave.

    Built on the same AttendanceDayRecord/DailyShiftLog engines used
    everywhere else (compute_day_record / compute_daily_shift_log via
    compute_month_records) -this endpoint only reads and joins their
    output for display, it does not change how anything is calculated.
    View-only: nothing here writes anything HR didn't already trigger
    elsewhere (compute_month_records persists AttendanceDayRecord as a
    side effect, same as every other page that reads attendance).

    `employment_type` is whose report it is: staff (/report-log) or production (/production-report-log); every mode
    lists only employees of that type (the staff detail mode keeps answering for any employee, as it always has).
    """
    from .models import CasualLeaveRequest, EmployeePermission
    from .attendance_final import compensation_prefetch_for_range, compute_month_records, month_summary_from_records
    from .shift_engine import _get_shift_for_date

    settings = settings_for(request)
    month_param = request.query_params.get("month")
    year_param = request.query_params.get("year")
    emp_id_param = request.query_params.get("employeeId")
    department_param = request.query_params.get("department")
    search_param = request.query_params.get("search")
    date_param = request.query_params.get("date")
    is_strict = settings.attendance_mode != "simple"

    # ── Daily mode: every matching employee, one row each, for one date ─────
    # Report Log's "Daily Leave Report" and "Daily Late Report" (Late/Permission/On-Leave + Informed status
    # export) -mutually exclusive with the month/year summary/detail modes
    # above. Reuses attendance_company_summary's bulk-prefetch-then-
    # compute_day_record loop (assignments/permissions/manual attendance all
    # fetched once for the whole roster) but keeps each employee's row
    # instead of collapsing to aggregate counts.
    if date_param:
        return _attendance_report_log_daily(
            request, date_param, department_param, search_param, settings, employment_type=employment_type,
        )

    if not month_param or not year_param:
        return Response({"error": "Provide month and year"}, status=400)
    try:
        m = int(month_param)
        y = int(year_param)
    except (ValueError, TypeError):
        return Response({"error": "Invalid month/year"}, status=400)

    # ── Detail mode: one employee, full day-by-day month ────────────────────
    if emp_id_param:
        detail_qs = scope_to_branch(Employee.objects, request).select_related("department", "designation")
        if employment_type == Employee.EMPLOYMENT_TYPE_PRODUCTION:
            detail_qs = detail_qs.filter(employment_type=employment_type)
        emp = detail_qs.filter(pk=emp_id_param, status="active").first()
        if not emp:
            return Response({"error": "Employee not found"}, status=404)

        records = compute_month_records(emp, y, m, settings)
        # Only approved CL/Permission/Leave requests are shown here -pending
        # ones aren't final yet and rejected ones didn't happen, so none of
        # the three belong on an attendance report.
        cl_map = {
            c.date: c for c in CasualLeaveRequest.objects.filter(
                employee=emp, date__year=y, date__month=m, status="approved",
            )
        }
        perm_map = {
            p.date: p for p in EmployeePermission.objects.filter(
                employee=emp, date__year=y, date__month=m, status="approved",
            )
        }
        month_start = date_type(y, m, 1)
        month_end = date_type(y, m, calendar.monthrange(y, m)[1])
        leave_map: dict = {}
        for lr in LeaveRequest.objects.filter(
            employee=emp, status="approved",
            start_date__lte=month_end.isoformat(), end_date__gte=month_start.isoformat(),
        ):
            lr_start = max(date_type.fromisoformat(str(lr.start_date)[:10]), month_start)
            lr_end = min(date_type.fromisoformat(str(lr.end_date)[:10]), month_end)
            cur = lr_start
            while cur <= lr_end:
                leave_map[cur] = lr
                cur += timedelta(days=1)

        dsl_map = {}
        if is_strict:
            dsl_map = {
                l.date: l for l in DailyShiftLog.objects.filter(
                    employee=emp, date__year=y, date__month=m,
                )
            }

        days = []
        for rec in records:
            shift = _get_shift_for_date(emp, rec.date)
            days.append(_full_day_row(
                emp, rec, shift, dsl_map.get(rec.date),
                cl_map.get(rec.date), perm_map.get(rec.date), leave_map.get(rec.date),
            ))
        return Response({
            "month": m, "year": y,
            "employee": {
                "id": emp.id,
                "code": emp.employee_code,
                "name": f"{emp.first_name} {emp.last_name}",
                "department": emp.department.name if emp.department else None,
                "designation": emp.designation.title if emp.designation else None,
            },
            "days": days,
        })

    # ── Summary mode: every matching employee, aggregate for the month ──────
    emps_qs = (
        scope_to_branch(Employee.objects, request)
        .filter(status="active", employment_type=employment_type)
        .select_related("department", "designation")
        .order_by("first_name")
    )
    if department_param:
        emps_qs = emps_qs.filter(department_id=department_param)
    if search_param:
        q = search_param.strip()
        emps_qs = emps_qs.filter(
            Q(employee_code__icontains=q) | Q(first_name__icontains=q) | Q(last_name__icontains=q)
        )
    emps = list(emps_qs)
    emp_ids = [e.id for e in emps]

    # Batched CL/Permission counts (one query each for every matching
    # employee) instead of a per-employee query -avoids N+1 as the employee
    # list grows.
    cl_counts: dict[int, int] = defaultdict(int)
    for row in (
        CasualLeaveRequest.objects.filter(
            employee_id__in=emp_ids, date__year=y, date__month=m, status="approved",
        ).values("employee_id").annotate(n=Count("id"))
    ):
        cl_counts[row["employee_id"]] = row["n"]

    perm_counts: dict[int, int] = defaultdict(int)
    for row in (
        EmployeePermission.objects.filter(
            employee_id__in=emp_ids, date__year=y, date__month=m, status="approved",
        ).values("employee_id").annotate(n=Count("id"))
    ):
        perm_counts[row["employee_id"]] = row["n"]

    # The company-wide compensation facts, read once for the whole roster instead of once per employee.
    comp_prefetch = compensation_prefetch_for_range(
        settings, date_type(y, m, 1), date_type(y, m, calendar.monthrange(y, m)[1])
    )
    employees = []
    for emp in emps:
        records = compute_month_records(emp, y, m, settings, comp_prefetch=comp_prefetch)
        summary = month_summary_from_records(records)
        employees.append(_month_summary_row(emp, summary, cl_counts[emp.id], perm_counts[emp.id]))

    return Response({"month": m, "year": y, "employees": employees})


@api_view(["GET"])
@require_hr
def attendance_report_log_sheet(request: Request) -> Response:
    """The Report Log's register (staff): see _attendance_report_log_sheet."""
    return _attendance_report_log_sheet(request, Employee.EMPLOYMENT_TYPE_STAFF)


@api_view(["GET"])
@require_hr
def attendance_production_report_log_sheet(request: Request) -> Response:
    """GET /api/attendance/production-report-log/sheet: the same register for production employees only."""
    return _attendance_report_log_sheet(request, Employee.EMPLOYMENT_TYPE_PRODUCTION)


def _attendance_report_log_sheet(request: Request, employment_type: str) -> Response:
    """
    GET /api/attendance/report-log/sheet?dateFrom=2026-09-01&dateTo=2026-09-30[&department=3&search=ram]
    (and /production-report-log/sheet: `employment_type` is whose register it is.)

    The classic paper "Monthly Attendance Sheet" register, reborn as a grid:
    every matching staff employee is a row, every date in [dateFrom, dateTo]
    is a column, one status cell per employee per day, plus a per-date
    "Strength" count (how many were present/half-shift that day) and a
    per-employee month summary for the totals column -mirrors the physical
    sheet's own Strength row and per-employee tally down the right edge.

    Powers Attendance Sheet (frontend/src/pages/hr/AttendanceSheet.tsx) for
    all three of its Day/Week/Month views -those are just this same
    endpoint given a 1-day, 7-day, or up to 31-day range, not three
    different code paths.

    Built on compute_range_records (attendance_final.py), the same engine
    every other attendance page reads -this endpoint only reshapes its
    output into a grid, it never changes how a day is judged. Range capped
    at 31 days so the payload stays bounded regardless of how the frontend
    drives it.
    """
    from .attendance_final import (
        compensation_prefetch_for_range, compute_range_records, half_period, month_summary_from_records,
    )

    date_from_param = request.query_params.get("dateFrom")
    date_to_param = request.query_params.get("dateTo")
    department_param = request.query_params.get("department")
    search_param = request.query_params.get("search")
    settings = settings_for(request)

    # Production register by pay cycle (owner 2026-11-16: "weekly, biweekly, monthly like payroll"):
    # ?payCycle=weekly|biweekly|monthly|auto[&around=YYYY-MM-DD] lists the workers ON that cycle over the cycle's pay period
    # that holds `around` (today when left out), worked out by the same grid production payroll uses
    # (production_period.resolve_cycle_period), so the register and the payroll page always show the same dates.
    # dateFrom/dateTo are then not needed. Staff have no pay cycles: the parameter is refused on the staff address.
    pay_cycle = None
    period_info = None
    cycle_counts = None
    pay_cycle_param = request.query_params.get("payCycle")
    if pay_cycle_param:
        from .production_cycles import CYCLE_DAYS, CYCLE_LABELS, CYCLES, normalize_cycle
        from .production_period import InvalidPeriodConfig, resolve_cycle_period

        is_production = employment_type == Employee.EMPLOYMENT_TYPE_PRODUCTION
        if is_production:
            # active workers on each cycle (the tabs show them); "auto" opens the cycle with the most (first on a tie)
            on_cycle = dict(
                scope_to_branch(Employee.objects, request)
                .filter(status="active", employment_type=employment_type)
                .values_list("production_pay_cycle")
                .annotate(n=Count("id"))
            )
            cycle_counts = {c: on_cycle.get(c, 0) for c in CYCLES}
        if is_production and pay_cycle_param == "auto":
            pay_cycle = max(CYCLES, key=lambda c: cycle_counts[c])
        else:
            pay_cycle = normalize_cycle(pay_cycle_param) if is_production else None
        if pay_cycle is None:
            return Response({"error": "payCycle must be weekly, biweekly or monthly (production only)"}, status=400)
        try:
            around = date_type.fromisoformat(request.query_params.get("around") or ist_today().isoformat())
        except ValueError:
            return Response({"error": "Invalid around date"}, status=400)
        try:
            date_from, date_to = resolve_cycle_period(around, settings, pay_cycle)
        except InvalidPeriodConfig as exc:
            return Response({"error": str(exc)}, status=400)
        period_info = {
            "cycle": pay_cycle,
            "label": CYCLE_LABELS.get(pay_cycle, pay_cycle),
            "days": CYCLE_DAYS.get(pay_cycle),
            "periodStart": date_from.isoformat(),
            "periodEnd": date_to.isoformat(),
            "cycleCounts": cycle_counts,
        }
    else:
        if not date_from_param or not date_to_param:
            return Response({"error": "Provide dateFrom and dateTo"}, status=400)
        try:
            date_from = date_type.fromisoformat(date_from_param)
            date_to = date_type.fromisoformat(date_to_param)
        except ValueError:
            return Response({"error": "Invalid dateFrom/dateTo"}, status=400)
    if date_to < date_from:
        return Response({"error": "dateTo must not be before dateFrom"}, status=400)
    if (date_to - date_from).days > 30:
        return Response({"error": "Range too large -31 days maximum"}, status=400)

    emps_qs = (
        scope_to_branch(Employee.objects, request)
        .filter(status="active", employment_type=employment_type)
        .select_related("department", "designation")
        .order_by("first_name")
    )
    if pay_cycle:
        emps_qs = emps_qs.filter(production_pay_cycle=pay_cycle)
    if department_param:
        emps_qs = emps_qs.filter(department_id=department_param)
    if search_param:
        q = search_param.strip()
        emps_qs = emps_qs.filter(
            Q(employee_code__icontains=q) | Q(first_name__icontains=q) | Q(last_name__icontains=q)
        )
    emps = list(emps_qs)

    dates = []
    d = date_from
    while d <= date_to:
        dates.append(d)
        d += timedelta(days=1)

    # Which half a Half Shift day was worked comes from the day record itself (attendance_final.half_period):
    # the arrival timeline says whether the first half was made (see arrival_rules.py).

    # The company-wide compensation facts, read once for the whole grid instead of once per employee.
    comp_prefetch = compensation_prefetch_for_range(settings, date_from, date_to)

    employees = []
    strength_by_date: dict = defaultdict(int)
    for emp in emps:
        records = compute_range_records(emp, date_from, date_to, settings, comp_prefetch=comp_prefetch)
        by_date = {r.date: r for r in records}
        days = []
        for d in dates:
            r = by_date.get(d)
            if r is None:
                days.append({"date": d.isoformat(), "status": None})
                continue
            half_day_period = None
            if r.status == "half_shift":
                period = half_period(r, settings)
                # No first punch (a relaxation topped an absent day up, a day set by hand) says nothing about which half
                # was worked: null, not a made-up "afternoon" (clients that do not check compensationKind first would
                # show "Half day (afternoon)").
                half_day_period = None if period is None else ("morning" if period == "morning" else "afternoon")
            days.append({
                "date": d.isoformat(),
                "status": r.status,
                "isLate": r.is_late,
                "isEarlyOut": r.early_leave,
                **penalty_early_out_json(r),
                "lateReason": r.late_reason,
                "arrivalZone": r.arrival_zone or None,
                "isHalfShift": r.is_half_shift,
                "halfDayPeriod": half_day_period,
                "firstPunch": r.first_punch.strftime("%H:%M") if r.first_punch else None,
                "lastPunch": r.last_punch.strftime("%H:%M") if r.last_punch else None,
                "shiftsEarned": str(r.shifts_earned) if r.shifts_earned is not None else None,
                # The compensation keys only on a day that has a marker (a missing key reads as null): three null keys on
                # every cell of a 230 x 31 grid are +0.5 MB of nothing.
                **(compensation_marker_json(r) if r.compensation_kind else {}),
                # likewise inProgress / provisionalUntil only on a provisional day (missing = false / null)
                **(progress_fields(r) if r.provisional_until else {}),
            })
            if r.status in ("present", "half_shift"):
                strength_by_date[d.isoformat()] += 1
        summary = month_summary_from_records(records)
        employees.append({
            "employeeId": emp.id,
            "employeeCode": emp.employee_code,
            "employeeName": f"{emp.first_name} {emp.last_name}".strip(),
            "department": emp.department.name if emp.department else None,
            "designation": emp.designation.title if emp.designation else None,
            "days": days,
            "summary": summary,
        })

    date_strs = [d.isoformat() for d in dates]
    return Response({
        "dateFrom": date_from.isoformat(),
        "dateTo": date_to.isoformat(),
        "dates": date_strs,
        "employees": employees,
        "strength": [strength_by_date.get(ds, 0) for ds in date_strs],
        # the pay period shown, when the register was asked by pay cycle (absent otherwise: old clients ignore it)
        **({"period": period_info} if period_info else {}),
    })


@api_view(["GET"])
@require_hr
def report_log_day_punches(request: Request) -> Response:
    """GET /api/attendance/report-log/day-punches?employeeId=&date=: see _report_log_day_punches (staff)."""
    return _report_log_day_punches(request, Employee.EMPLOYMENT_TYPE_STAFF)


@api_view(["GET"])
@require_hr
def production_report_log_day_punches(request: Request) -> Response:
    """GET /api/attendance/production-report-log/day-punches?employeeId=&date=: the same, production employees."""
    return _report_log_day_punches(request, Employee.EMPLOYMENT_TYPE_PRODUCTION)


def _report_log_day_punches(request: Request, employment_type: str) -> Response:
    """
    Every punch one employee made on one day, for the Report Log register's day card (owner 2026-11-16: a click on a
    day shows all the day's punches, how many and each time). Asked when a cell is opened, so the month grid itself stays
    light. A production employee's day is the SHIFT day once the shift-table rules judge it (a night worker's 05:30
    closing punch belongs to the night it began, flagged nextDay), exactly as Attendance Search lists it; anyone else
    gets the date's punches in time order. IN / OUT follow the order (first IN, then OUT, ...), like Attendance Search.
    Read only.
    """
    emp_id = request.query_params.get("employeeId")
    date_str = request.query_params.get("date")
    if not emp_id or not date_str:
        return Response({"error": "employeeId and date are required"}, status=400)
    try:
        d = date_type.fromisoformat(date_str)
    except ValueError:
        return Response({"error": "Invalid date"}, status=400)
    emp = (
        scope_to_branch(Employee.objects, request)
        .filter(pk=emp_id, employment_type=employment_type)
        .only("id", "employee_code", "first_name", "last_name", "employment_type")
        .first()
        if str(emp_id).isdigit()
        else None
    )
    if not emp:
        return Response({"error": "Employee not found"}, status=404)

    prod_rules, prod_days = _production_shift_days(emp, d, d)
    if d in prod_days:
        logs = [log for _secs, log in prod_days[d]]
    else:
        logs = list(AttendanceLog.objects.filter(employee=emp, date=d).order_by("punch_time", "id"))
    from .report_log_day_detail import day_detail

    # the shift the day was judged against, how its credit was earned and what was detected (the card's left side)
    detail = day_detail(emp, d, settings_for(request), prod_rules, prod_days.get(d))
    punches = [
        {
            "time": log.punch_time.strftime("%H:%M:%S"),
            "type": "IN" if i % 2 == 0 else "OUT",
            "source": log.source,
            "sourceLabel": source_label(log.source),
            **({"nextDay": True} if log.date > d else {}),
        }
        for i, log in enumerate(logs)
    ]
    return Response({
        "employeeId": emp.id,
        "employeeCode": emp.employee_code,
        "employeeName": f"{emp.first_name} {emp.last_name}".strip(),
        "date": d.isoformat(),
        "count": len(punches),
        "punches": punches,
        **detail,
    })


@api_view(["PATCH"])
@require_hr
def set_day_informed(request: Request) -> Response:
    """The Report Log's Informed call (staff address, any employee as before): see _set_day_informed."""
    return _set_day_informed(request, None)


@api_view(["PATCH"])
@require_hr
def set_production_day_informed(request: Request) -> Response:
    """PATCH /api/attendance/production-report-log/day-informed: the same call, production employees only."""
    return _set_day_informed(request, Employee.EMPLOYMENT_TYPE_PRODUCTION)


def _set_day_informed(request: Request, employment_type: str | None) -> Response:
    """
    Report Log's Daily Leave Report: HR marks/updates whether an on-leave employee
    informed in advance. Body: {employeeId, date, isInformed}. A pure report
    annotation, not an attendance reclassification -deliberately does not
    touch source/status/any other field, so it's invisible to every other
    page's attendance logic and safely survives a later recompute (see
    AttendanceDayRecord.is_informed's docstring in models.py).
    """
    from .attendance_final import compute_day_record
    from .models import AttendanceDayRecord

    data = request.data
    emp_id = data.get("employeeId")
    date_str = data.get("date")
    if not emp_id or not date_str:
        return Response({"error": "employeeId and date are required"}, status=400)
    if "isInformed" not in data:
        return Response({"error": "isInformed is required"}, status=400)

    emp_qs = scope_to_branch(Employee.objects, request)
    if employment_type:
        emp_qs = emp_qs.filter(employment_type=employment_type)
    emp = emp_qs.filter(pk=emp_id).first()
    if not emp:
        return Response({"error": "Employee not found"}, status=404)
    try:
        d = date_type.fromisoformat(date_str)
    except ValueError:
        return Response({"error": "Invalid date"}, status=400)

    record = AttendanceDayRecord.objects.filter(employee=emp, date=d).first()
    if record is None:
        record = compute_day_record(emp, d)

    is_informed = data["isInformed"]
    record.is_informed = bool(is_informed) if is_informed is not None else None
    record.save(update_fields=["is_informed"])

    return Response({"employeeId": emp.id, "date": str(d), "isInformed": record.is_informed})


@api_view(["GET"])
@require_hr
def attendance_search(request: Request) -> Response:
    """
    GET /api/attendance/search?query=<employee code or name>&date=YYYY-MM-DD
    (date defaults to today) -HR-facing lookup: find an employee by Employee
    Code or Name and see their shift plus all 4 punch slots for that day,
    each tagged with its source (Biometric, Geo Punch, On-Duty, HR Entry,
    Manual Entry). Branch-scoped, capped at 25 matches.
    """
    from .shift_engine import _get_shift_for_date

    query = (request.query_params.get("query") or "").strip()
    if not query:
        return Response({"error": "query is required"}, status=400)

    date_str = request.query_params.get("date")
    d = ist_today()
    if date_str:
        try:
            d = datetime.fromisoformat(date_str).date()
        except ValueError:
            return Response({"error": "Invalid date format"}, status=400)

    emps = list(
        scope_to_branch(Employee.objects, request)
        .select_related("department", "designation")
        .defer("photo_url")  # never shown here; a base64 data URL of up to ~2 MB per employee
        .filter(
            Q(employee_code__icontains=query)
            | Q(first_name__icontains=query)
            | Q(last_name__icontains=query),
            status="active",
        )
        .order_by("employee_code")[:25]
    )

    # The matches' punches, shift assignments and production shift days in a fixed number of queries for all of them,
    # not a few per match.
    emp_ids = [emp.id for emp in emps]
    logs_by_emp: dict[int, list] = {}
    for log in AttendanceLog.objects.filter(employee_id__in=emp_ids, date=d).order_by("punch_time", "id"):
        logs_by_emp.setdefault(log.employee_id, []).append(log)
    assignment_of = _assignments_on(emp_ids, d)
    _prod_rules, prod_days = _production_roster_days(
        [emp.id for emp in emps if emp.employment_type == "production"], d
    )

    results = []
    for emp in emps:
        logs = logs_by_emp.get(emp.id, [])
        # Displayed IN/OUT alternates by time-sorted position rather than the
        # raw stored punch_type -a Geo/On-Duty punch captured before that
        # day's biometric sync catches up can end up with a stale stored
        # type once sync backfills an earlier punch (see
        # geo_attendance_views._next_punch); position-based labeling can't
        # go stale the same way, since it's derived fresh every read.
        #
        # Every punch that exists is shown here, uncapped -this is display
        # only. Shift-value calculation elsewhere still uses just the first
        # and last punch (P1/P4); showing every punch on this search page
        # doesn't change that logic at all.
        punches = [
            {
                "time": log.punch_time.strftime("%H:%M:%S"),
                "type": "IN" if i % 2 == 0 else "OUT",
                "source": log.source,
                "sourceLabel": source_label(log.source),
            }
            for i, log in enumerate(logs)
        ]
        # Production, once the shift-table rules judge the date: the SHIFT day's punches (a night's closing punch made
        # the next morning is listed here, marked nextDay, and not again on the date it was made). No entry: a staff
        # member, a date the rules do not judge, or a day HR overrode by hand - the raw punches stay.
        if emp.id in prod_days:
            punches = _shift_day_punch_dicts(prod_days[emp.id], d, seconds=True)
        while len(punches) < 4:
            punches.append(None)

        asgn = assignment_of.get(emp.id)
        shift = _get_shift_for_date(emp, d, assignments=[asgn] if asgn else [])
        results.append({
            "employeeId": emp.id,
            "employeeCode": emp.employee_code,
            "employeeName": f"{emp.first_name} {emp.last_name}",
            "department": emp.department.name if emp.department_id and emp.department else None,
            "designation": emp.designation.title if emp.designation_id and emp.designation else None,
            "shift": _assigned_shift_json(shift),
            "punches": punches,
            "totalPunches": len([p for p in punches if p]),
        })

    return Response({"date": str(d), "query": query, "count": len(results), "results": results})


@api_view(["GET"])
@require_hr
def attendance_search_range(request: Request) -> Response:
    """
    GET /api/attendance/search/range?employeeId=123&startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
    One employee's full day-by-day attendance picture across an arbitrary
    date range -powers the Week/Month/Custom Range filters on the
    Attendance Search page once a specific employee has been picked from
    the query match list. Each day carries the same punch/source shape as
    attendance_search() above, plus the day's computed status/late flag
    and any approved Leave or Permission record covering that date.
    Capped at 100 days per request to keep this a bounded single-employee
    lookup rather than an unbounded report query.
    """
    from .attendance_final import compute_range_records
    from .models import CasualLeaveRequest, EmployeePermission
    from .shift_engine import _get_shift_for_date

    emp_id = request.query_params.get("employeeId")
    if not emp_id:
        return Response({"error": "employeeId is required"}, status=400)

    emp = (
        scope_to_branch(Employee.objects, request)
        .select_related("department", "designation")
        .filter(pk=emp_id, status="active")
        .first()
    )
    if not emp:
        return Response({"error": "Employee not found"}, status=404)

    start_str = request.query_params.get("startDate")
    end_str = request.query_params.get("endDate")
    try:
        date_from = date_type.fromisoformat(start_str) if start_str else _today()
        date_to = date_type.fromisoformat(end_str) if end_str else _today()
    except ValueError:
        return Response({"error": "Invalid date format"}, status=400)

    if date_from > date_to:
        date_from, date_to = date_to, date_from
    if (date_to - date_from).days > 100:
        return Response({"error": "Date range is too large -please select 100 days or fewer"}, status=400)

    records = compute_range_records(emp, date_from, date_to)

    logs = list(
        AttendanceLog.objects.filter(employee=emp, date__gte=date_from, date__lte=date_to)
        .order_by("date", "punch_time")
    )
    logs_by_date: dict = {}
    for log in logs:
        logs_by_date.setdefault(log.date, []).append(log)

    leave_map: dict = {}
    for lr in LeaveRequest.objects.filter(
        employee=emp, status="approved",
        start_date__lte=date_to.isoformat(), end_date__gte=date_from.isoformat(),
    ):
        lr_start = max(date_type.fromisoformat(str(lr.start_date)[:10]), date_from)
        lr_end = min(date_type.fromisoformat(str(lr.end_date)[:10]), date_to)
        cur = lr_start
        while cur <= lr_end:
            leave_map[cur] = lr
            cur += timedelta(days=1)

    perm_map = {
        p.date: p for p in EmployeePermission.objects.filter(
            employee=emp, date__gte=date_from, date__lte=date_to, status="approved",
        )
    }
    cl_map = {
        c.date: c for c in CasualLeaveRequest.objects.filter(
            employee=emp, date__gte=date_from, date__lte=date_to, status="approved",
        )
    }

    # Production, once the shift-table rules judge a date: the SHIFT day's punches (see attendance_search).
    _prod_rules, prod_days = _production_shift_days(emp, date_from, date_to)

    days = []
    for rec in records:
        day_logs = logs_by_date.get(rec.date, [])
        if rec.date in prod_days:
            day_logs = [log for _secs, log in prod_days[rec.date]]
        # See attendance_search()'s identical comment above -IN/OUT is
        # derived from time-sorted position, not the raw stored punch_type,
        # so a stale label from the cross-source ordering bug can't surface.
        # Every punch is shown, uncapped (display only -shift-value math
        # elsewhere still only uses the first and last punch).
        punches = [
            {
                "time": log.punch_time.strftime("%H:%M:%S"),
                "type": "IN" if i % 2 == 0 else "OUT",
                "source": log.source,
                "sourceLabel": source_label(log.source),
                **({"nextDay": True} if log.date > rec.date else {}),
            }
            for i, log in enumerate(day_logs)
        ]
        while len(punches) < 4:
            punches.append(None)

        leave = leave_map.get(rec.date)
        perm = perm_map.get(rec.date)
        cl = cl_map.get(rec.date)
        days.append({
            "date": str(rec.date),
            "status": rec.status,
            "isLate": bool(rec.is_late),
            "isEarlyOut": bool(rec.early_leave),
            **penalty_early_out_json(rec),
            "lateReason": rec.late_reason,
            "arrivalZone": rec.arrival_zone or None,
            "isHalfShift": bool(rec.is_half_shift),
            "lateAfternoon": bool(rec.late_afternoon),
            **permission_flags_json(rec),
            "permissionAfternoon": bool(rec.permission_afternoon),
            "isCompensationDay": bool(rec.is_compensation_day),
        "isHalfDayLeave": bool(rec.is_half_day_leave),
            "totalPunches": len(day_logs) if rec.date in prod_days else rec.total_punches,
            "punches": punches,
            "casualLeave": {"status": cl.status, "reason": cl.reason} if cl else None,
            "leave": {"status": leave.status, "type": leave.type, "reason": leave.reason} if leave else None,
            "permission": (
                {
                    "status": perm.status,
                    "type": perm.type,
                    "time": perm.permission_time.strftime("%H:%M") if perm.permission_time else None,
                    "reason": perm.reason,
                }
                if perm else None
            ),
            **progress_fields(rec),
        })

    shift = _get_shift_for_date(emp, date_to)
    return Response({
        "employeeId": emp.id,
        "employeeCode": emp.employee_code,
        "employeeName": f"{emp.first_name} {emp.last_name}",
        "department": emp.department.name if emp.department_id and emp.department else None,
        "designation": emp.designation.title if emp.designation_id and emp.designation else None,
        "shift": _assigned_shift_json(shift),
        "startDate": str(date_from),
        "endDate": str(date_to),
        "days": days,
    })


@api_view(["POST"])
@require_hr
def compute_shift_logs(request: Request) -> Response:
    """
    POST /api/attendance/compute-shifts/
    Body: { "date": "2026-07-01" }  -recompute for all staff that day
    Body: { "month": 7, "year": 2026 }  -recompute entire month
    Body: { "month": 7, "year": 2026, "employeeId": 123 }  -one employee
    """
    from .shift_engine import compute_daily_shift_log, compute_monthly_shift_summary, recompute_date, NEW_ATTENDANCE_RULE_CUTOVER, resolve_day_punch_logs
    from collections import defaultdict

    data = request.data
    date_param = data.get("date")
    month_param = data.get("month")
    year_param = data.get("year")
    emp_id_param = data.get("employeeId")

    if date_param:
        try:
            d = date_type.fromisoformat(str(date_param))
        except (ValueError, TypeError):
            return Response({"error": "Invalid date"}, status=400)
        count = recompute_date(d)
        return Response({"ok": True, "computed": count, "date": str(d)})

    if month_param and year_param:
        try:
            m = int(month_param)
            y = int(year_param)
        except (ValueError, TypeError):
            return Response({"error": "Invalid month/year"}, status=400)

        import calendar as cal
        days_in_month = cal.monthrange(y, m)[1]
        today_d = _today()

        # Scoped: this recomputes and persists shift logs, so an unscoped
        # queryset let a branch user rewrite every other branch's records.
        emp_qs = scope_to_branch(Employee.objects, request).filter(
            status="active", employment_type="staff"
        )
        if emp_id_param:
            emp_qs = emp_qs.filter(pk=emp_id_param)

        emps = list(emp_qs)
        total_computed = 0
        payroll_settings = settings_for(request)

        # One query for the whole month (+1 day padding each side, for
        # cross-midnight punch reattribution's neighbor-day lookups) instead
        # of one per day -{employee_id: {date: [AttendanceLog, ...]}}.
        month_start = date_type(y, m, 1)
        month_end = date_type(y, m, days_in_month)
        all_logs = list(
            AttendanceLog.objects.filter(
                date__gte=month_start - timedelta(days=1),
                date__lte=month_end + timedelta(days=1),
                employee__in=emps,
            ).order_by("punch_time")
        )
        logs_by_emp: dict = defaultdict(lambda: defaultdict(list))
        for log in all_logs:
            logs_by_emp[log.employee_id][log.date].append(log)

        for day in range(1, days_in_month + 1):
            d = date_type(y, m, day)
            if d > today_d:
                break
            for emp in emps:
                emp_logs_by_date = logs_by_emp.get(emp.id, {})
                punches = resolve_day_punch_logs(
                    emp, d, emp_logs_by_date.get(d, []), payroll_settings,
                    logs_by_date=emp_logs_by_date,
                )
                compute_daily_shift_log(emp, d, punches, legacy=d < NEW_ATTENDANCE_RULE_CUTOVER)
                total_computed += 1

        # Recompute monthly summaries -with payroll's own working days and daily rate, so the row
        # this writes is the same one a payroll run would write (whichever ran last used to win,
        # and this button used calendar days: Sunday/holiday lates entered the pool and the daily
        # rate was salary / calendar days).
        from decimal import Decimal
        from .payroll_views import staff_daily_rate, staff_working_days
        for emp in emps:
            daily_rate = None
            counted = None
            if emp.employment_type == "staff":
                working = staff_working_days(emp, m, y)
                counted = set(working)
                if emp.salary_amount and working:
                    # payroll's own per-day salary (salary / the company month, holidays included; rounded to the paisa
                    # like payroll): every shift deduction is priced from it, so this row matches the payslip
                    daily_rate = staff_daily_rate(emp, m, y)
            elif emp.salary_amount:
                _, dm = cal.monthrange(y, m)
                daily_rate = Decimal(str(emp.salary_amount)) / dm
            compute_monthly_shift_summary(emp, y, m, daily_rate, counted_dates=counted)

        return Response({
            "ok": True,
            "computed": total_computed,
            "month": m,
            "year": y,
            "employees": len(emps),
        })

    return Response({"error": "Provide date or month+year"}, status=400)


@api_view(["GET"])
@require_hr
def attendance_late_summary(request: Request) -> Response:
    """
    GET /api/attendance/late-summary/?month=7&year=2026
    Returns monthly late summary for all staff employees.
    """
    try:
        m = int(request.query_params.get("month", _today().month))
        y = int(request.query_params.get("year", _today().year))
    except (ValueError, TypeError):
        return Response({"error": "Invalid month/year"}, status=400)

    summaries = (
        scope_to_branch(MonthlyShiftSummary.objects, request, field="employee__branch_id")
        .filter(year=y, month=m)
        .select_related("employee__department", "employee__designation")
        .order_by("employee__first_name")
    )

    # Half-day counts from the day records -the verdict Half-Day Detection writes (a summary row is
    # only ever created by computing its employee's month, which persists these). DailyShiftLog's
    # own 0.5 came from a different rule and can disagree with the halves actually attended.
    from .models import AttendanceDayRecord

    half_shift_map: dict[int, int] = {}
    for eid in AttendanceDayRecord.objects.filter(
        date__year=y, date__month=m, status="half_shift",
    ).values_list("employee_id", flat=True):
        half_shift_map[eid] = half_shift_map.get(eid, 0) + 1

    results = []
    for s in summaries:
        emp = s.employee
        results.append({
            "employeeId": emp.id,
            "employeeCode": emp.employee_code,
            "employeeName": f"{emp.first_name} {emp.last_name}",
            "department": emp.department.name if emp.department else None,
            "totalShifts": str(s.total_shifts),
            "halfShiftDays": half_shift_map.get(emp.id, 0),
            "totalLateCount": s.total_late_count,
            "permissionOverageCount": s.permission_overage_count,
            "permissionsUsed": s.permissions_used,
            "billableLateCount": s.billable_late_count,
            "shiftDeductions": str(s.shift_deductions),
            "salaryDeductionAmount": str(s.salary_deduction_amount),
        })

    return Response({"month": m, "year": y, "employees": results})


@api_view(["GET"])
@require_auth
def employee_shift_monthly_stats(request: Request) -> Response:
    """
    GET /api/attendance/employee-shift-stats/?employee_id=X&month=M&year=Y
    Returns detailed monthly shift stats for one employee (used by Manage Shift
    panel, and self-service by the mobile app's My Shift page).
    An employee token always gets their own stats, ignoring employee_id.
    """
    import calendar as _cal
    from collections import defaultdict as _dd
    from decimal import Decimal as _D

    token_emp_id = get_token_employee_id(request)
    if token_emp_id:
        emp_id = token_emp_id
    else:
        from .auth import is_hr
        if not is_hr(request):
            return Response({"error": "HR access required"}, status=403)
        emp_id = request.query_params.get("employee_id")
    try:
        m = int(request.query_params.get("month", _today().month))
        y = int(request.query_params.get("year", _today().year))
    except (ValueError, TypeError):
        return Response({"error": "Invalid month/year"}, status=400)

    try:
        emp = Employee.objects.select_related("department", "designation").get(pk=emp_id)
    except (Employee.DoesNotExist, TypeError, ValueError):
        return Response({"error": "Employee not found"}, status=404)

    days_in_month = _cal.monthrange(y, m)[1]
    today = _today()

    from .attendance_final import compute_month_records, day_calendar_facts, day_kind_json, month_summary_from_records

    # The exact same day-by-day engine payroll and the HR portal's
    # Attendance Search / Attendance page use -so this endpoint (mobile My
    # Shift, the Employee Web App's My Shift + Attendance pages, and HR's
    # Manage Shift panel) can never disagree with the Attendance page again.
    # Previously this view ran its own inline day loop keyed off
    # DailyShiftLog, a table that is ONLY ever written in strict attendance
    # mode -in simple mode (this deployment's mode) DailyShiftLog rows are
    # never created at all, so every count below silently computed as 0/near-
    # zero regardless of real attendance. That was the root cause of "Monthly
    # Attendance Summary" showing wrong numbers on mobile.
    day_records = {r.date: r for r in compute_month_records(emp, y, m)}

    # DailyShiftLog is still consulted per-day, purely for the granular
    # Late-Morning-vs-Late-Return split that only strict mode's 4-punch
    # engine actually computes (simple mode has no lunch-return concept at
    # all) -when it doesn't exist for a day, both fall back to the
    # canonical single is_late flag attributed to "morning".
    shift_logs: dict[date_type, object] = {
        sl.date: sl
        for sl in DailyShiftLog.objects.filter(employee=emp, date__year=y, date__month=m)
    }

    # ── Raw biometric/manual punches keyed by date string -display only ────
    punches_by_date: dict[str, list] = _dd(list)
    for log in AttendanceLog.objects.filter(
        employee=emp, date__year=y, date__month=m
    ).order_by("date", "punch_time"):
        date_key = log.date.isoformat()
        # IN/OUT alternates by time-sorted position within the day (the
        # current list length is that position, since rows arrive in
        # date/punch_time order already) rather than the raw stored
        # punch_type -see attendance_search()'s comment for why.
        position = len(punches_by_date[date_key])
        punches_by_date[date_key].append({
            "time": log.punch_time.strftime("%H:%M"),
            "type": "IN" if position % 2 == 0 else "OUT",
            "source": log.source,
            "sourceLabel": source_label(log.source),
        })
    # Production shift days (see attendance_employee_history): the night's closing punch is on the day it belongs to.
    _prod_rules, prod_days = _production_shift_days(emp, date_type(y, m, 1), date_type(y, m, days_in_month))
    for shift_date, resolved in prod_days.items():
        punches_by_date[str(shift_date)] = _shift_day_punch_dicts(resolved, shift_date)

    # ── Manual attendance records -display only (notes/hours worked) ───────
    prefix = f"{y}-{str(m).zfill(2)}"
    manual_by_date = {
        str(a.date): a
        for a in Attendance.objects.filter(employee=emp, date__startswith=prefix)
    }

    # ── Leave type per date -compute_day_record only exposes status=on_leave,
    #    not which leave type, so that's still resolved separately for display.
    month_start = date_type(y, m, 1)
    month_end = date_type(y, m, days_in_month)
    leave_date_map: dict[str, str] = {}
    for lr in LeaveRequest.objects.filter(
        employee=emp, status="approved",
        start_date__lte=month_end.isoformat(),
        end_date__gte=month_start.isoformat(),
    ):
        lr_start = max(date_type.fromisoformat(str(lr.start_date)), month_start)
        lr_end = min(date_type.fromisoformat(str(lr.end_date)), month_end)
        cur = lr_start
        while cur <= lr_end:
            leave_date_map[cur.isoformat()] = getattr(lr, "type", "Leave")
            cur += timedelta(days=1)

    holidays_by_date, casual_dates = day_calendar_facts(emp, y, m)

    daily = []
    for day in range(1, days_in_month + 1):
        cur = date_type(y, m, day)
        date_str = cur.isoformat()
        is_future = cur > today

        punches = punches_by_date.get(date_str, [])
        manual = manual_by_date.get(date_str)
        rec = day_records.get(cur)

        if is_future:
            status = "future"
        elif rec is not None:
            status = rec.status
        else:
            status = "absent"

        first_in = rec.first_punch.strftime("%H:%M") if rec and rec.first_punch else (punches[0]["time"] if punches else None)
        last_out = rec.last_punch.strftime("%H:%M") if rec and rec.last_punch else (punches[-1]["time"] if len(punches) > 1 else None)
        shifts_done = rec.shifts_earned if rec else _D("0")
        is_half = bool(rec.is_half_shift) if rec else False
        is_late = bool(rec.is_late) if rec else False

        sl = shift_logs.get(cur)
        # Morning lateness is the day record's own is_late -that is the verdict that already knows
        # about an approved permission moving the start. DailyShiftLog.late_morning can be stale (the
        # HR "compute shifts" button rewrites it against the plain shift), so it is only trusted for
        # the lunch-return split it alone records.
        late_am = is_late
        late_ret = sl.late_return if sl else False

        daily.append({
            "date": date_str,
            "day": cur.strftime("%a"),
            "status": status,
            "firstPunch": first_in,
            "lastPunch": last_out,
            "totalPunches": len(punches) if cur in prod_days else (rec.total_punches if rec else len(punches)),
            "source": (punches[0]["source"] if punches else ("manual" if manual else None)),
            "sourceLabel": (rec.primary_source if rec and rec.primary_source else None) or (source_label(punches[0]["source"]) if punches else None),
            "leaveType": leave_date_map.get(date_str),
            "shiftsCompleted": str(shifts_done) if rec else None,
            "isHalfShift": is_half,
            "isLate": is_late,
            "isEarlyOut": bool(rec.early_leave) if rec else False,
            **penalty_early_out_json(rec),
            "lateReason": rec.late_reason if rec else None,
            "arrivalZone": (rec.arrival_zone or None) if rec else None,
            "lateMorning": late_am,
            "lateReturn": late_ret,
            "lateAfternoon": bool(rec.late_afternoon) if rec else False,
            **permission_flags_json(rec),
            "permissionAfternoon": bool(rec.permission_afternoon) if rec else False,
            "isCompensationDay": bool(rec.is_compensation_day) if rec else False,
            "isHalfDayLeave": bool(rec.is_half_day_leave) if rec else False,
            **day_kind_json(emp, cur, holidays_by_date, casual_dates),
            # TODAY while the shift is still running: "In progress", left out of every total below until it is final
            **progress_fields(rec),
        })

    summary = month_summary_from_records(list(day_records.values()))
    # "Present" here means full-shift days specifically -Half Shift is its
    # own bucket, matching the Attendance page / Attendance Search's summary
    # cards (present + halfShift kept distinct there too, not merged).
    present_days = summary["present"]
    full_shift_days = summary["present"]
    half_shift_days = summary["halfShift"]
    absent_days = summary["absent"]
    leave_days = summary["onLeave"]
    total_late = summary["late"]
    total_effective_shifts = summary["totalShifts"]
    late_morning_days = sum(1 for d in daily if d["lateMorning"] and not d["inProgress"])
    late_return_days = sum(1 for d in daily if d["lateReturn"] and not d["inProgress"])
    in_progress_dates = {date_type.fromisoformat(d["date"]) for d in daily if d["inProgress"]}

    # ── Live permission/late-deduction preview -same formula payroll uses
    #    (payroll_views.py), computed fresh from the day loop above rather
    #    than depending on a MonthlyShiftSummary row that only exists once
    #    HR has actually run payroll for this month (previously this whole
    #    block was `None` -and silently wrong before that, since it too
    #    read from DailyShiftLog-derived late counts -until the first
    #    payroll run of the month).
    from .models import EmployeePermission, PayrollSettings
    from .attendance_final import late_pool_summary
    from .payroll_views import (
        late_pool_pricing,
        permission_summary_json,
        staff_daily_rate,
        staff_working_days,
    )

    approved_permissions = EmployeePermission.objects.filter(
        employee=emp, date__year=y, date__month=m, status="approved",
    ).count()
    ps_late = PayrollSettings.get()
    late_in_count = early_out_count = 0
    free_allowance = max(0, int(ps_late.late_free_allowance or 0))
    permission_cap = max(0, int(ps_late.permission_monthly_cap or 0))
    salary_deduction_amount = _D("0")
    # Permission Deduction Slabs (staff): the additive block every app may ignore. Production never has one.
    permission_pricing_json = {
        "permissionPricingEnabled": False,
        "permissionFreeAllowance": max(0, int(ps_late.permission_free_allowance or 0)),
        "permissionPricedCount": 0,
        "permissionBillableCount": 0,
        "lateShiftDeductions": None,
        "permissionShiftDeductions": 0.0,
        "permissionDeductionAmount": "0",
    }

    if emp.employment_type == "staff":
        # Staff: EXACTLY payroll's late pool -the same working days, the same shared counting
        # (attendance_final.late_pool_summary), the same configurable free allowance and slab
        # table -so this preview can never disagree with the payslip it previews.
        working_days_list = staff_working_days(emp, m, y)
        pool = late_pool_summary(
            list(day_records.values()),
            approved_permissions,
            ps_late,
            counted_dates=set(working_days_list) - in_progress_dates,
        )
        late_in_count, early_out_count = pool["late_in"], pool["early_out"]
        permissions_used = pool["free_used"]
        billable_late = pool["billable"]
        permission_overage_count = pool["excess_permissions"]
        daily_rate = None
        if emp.salary_amount and working_days_list:
            # payroll's own per-day salary: salary / the company month (holidays included), never / the working days
            daily_rate = staff_daily_rate(emp, m, y)
        # Payroll's own pricing: the late pool through the late slabs and (switch ON) the excess permissions through
        # the permission slabs. shiftDeductions / salaryDeductionAmount stay the TOTAL the employee loses, as the
        # installed apps expect; the parts ride along as additive keys.
        pricing = late_pool_pricing(pool, ps_late, daily_rate)
        shift_deductions = _D(str(pricing["shifts"]))
        salary_deduction_amount = pricing["penalty"]
        permission_json = permission_summary_json(pool, ps_late, approved_permissions, pricing)
        permission_pricing_json.update(
            {
                "permissionPricingEnabled": permission_json["enabled"],
                "permissionPricedCount": permission_json["priced"],
                "permissionBillableCount": permission_json["billable"],
                "lateShiftDeductions": float(pricing["late_shifts"]),
                "permissionShiftDeductions": float(pricing["permission_shifts"]),
                "permissionDeductionAmount": str(pricing["permission_penalty"]),
            }
        )
    else:
        # Production keeps its own separate late policy (see payroll_views' production engine);
        # the generic preview below is unchanged for them.
        total_late_for_deduction = total_late + approved_permissions
        permissions_used = min(total_late_for_deduction, 3)
        billable_late = max(0, total_late_for_deduction - 3)
        shift_deductions = _D(str(billable_late // 3)) * _D("0.25")
        permission_overage_count = max(0, approved_permissions - 3)

    summary_data = {
        "totalShifts": str(total_effective_shifts),
        "totalLateCount": total_late,
        "permissionsUsed": permissions_used,
        "permissionOverageCount": permission_overage_count,
        "billableLateCount": billable_late,
        "shiftDeductions": str(shift_deductions),
        "salaryDeductionAmount": str(salary_deduction_amount),
        # Additive (new clients show the full breakdown; old ones ignore these).
        "lateInCount": late_in_count,
        "earlyOutCount": early_out_count,
        "excessPermissionCount": permission_overage_count,
        "freeAllowance": free_allowance,
        "permissionMonthlyCap": permission_cap,
        **permission_pricing_json,
    }

    return Response({
        "employeeId": emp.id,
        "employeeCode": emp.employee_code,
        "employeeName": f"{emp.first_name} {emp.last_name}",
        "department": emp.department.name if emp.department else None,
        "designation": emp.designation.title if emp.designation else None,
        "employmentType": emp.employment_type,
        "month": m,
        "year": y,
        "presentDays": present_days,
        "absentDays": absent_days,
        "leaveDays": leave_days,
        "halfShiftDays": half_shift_days,
        "fullShiftDays": full_shift_days,
        "totalEffectiveShifts": str(total_effective_shifts),
        "lateMorningDays": late_morning_days,
        "lateReturnDays": late_return_days,
        "totalLateCount": total_late,
        "summary": summary_data,
        # The company-wide rules this employee's days were judged by, so the app can state the
        # real half-day windows (they are NOT the shift template's first_half_end) and hide
        # Early-Out wording when that detection is switched off. Read-only, nothing sensitive.
        "policy": {
            "morningLateInEnabled": bool(ps_late.morning_late_in_enabled),
            "eveningEarlyOutEnabled": bool(ps_late.evening_early_out_enabled),
            # Retired fixed cut-off, still returned for the installed apps; the real limit is per shift now:
            # shift start + grace + the three windows below (arrival_rules.py).
            "halfDayFirstHalfEnd": str(ps_late.half_day_first_half_end_time)[:5],
            "halfDaySecondHalfStart": str(ps_late.half_day_second_half_start_time)[:5],
            "lateWindowMinutes": ps_late.arrival_late_window_minutes,
            "permissionWindowMinutes": ps_late.arrival_permission_window_minutes,
            "arrivalExtraMinutes": ps_late.arrival_extra_minutes,
            "arrivalQuarterDeduction": float(ps_late.arrival_quarter_deduction),
            "permissionMonthlyCap": permission_cap,
            "freeAllowance": free_allowance,
            "permissionDurationMinutes": 60,
            # Permission Deduction Slabs (additive: the installed apps ignore these). Staff only; the slab table
            # itself is company-wide and read-only here.
            "permissionPricingEnabled": bool(ps_late.permission_pricing_enabled) and emp.employment_type == "staff",
            "permissionFreeAllowance": max(0, int(ps_late.permission_free_allowance or 0)),
            "permissionDeductionSlabs": (
                list(ps_late.permission_deduction_slabs or []) if emp.employment_type == "staff" else []
            ),
        },
        "dailyLogs": daily,
    })
