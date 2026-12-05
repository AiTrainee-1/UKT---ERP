"""What the attendance calendar on the payroll details page needs beyond the day-by-day breakdown a payroll stores.

A payroll stores what each WORKING day was counted as (present, absent, half ...). The calendar also has to tell apart, for the
whole period, the things that breakdown cannot say:

    holidayName       the declared holiday's own name (a holiday day used to read blank)
    casualLeave       an approved Casual Leave day (it is stored as an ordinary Present day)
    isLate/isEarlyOut the two arrival / departure flags, separately (Late In and Early Out have their own colours)
    compensationType  "compensation" | "sunday_compensation" | "ot_compensation": the compensation behind the day
    onDuty            where an On-Duty request stands for the day: it only counts once HR approved the request AND the
                      punches are there (see ON_DUTY_STATES)
    offDays           the days the payroll does not list (Sundays, holidays, a Saturday off) with their name, and the real
                      attendance when somebody worked one: a worked Sunday shows what was worked, not "holiday"
    hrEdit            (2026-11-02) the day's latest HR attendance edit and where its approval stands (hr_edit_marks.py).
                      Only on a day HR edited: the key is left out otherwise (the PayrollDetails TypeScript contract
                      declares it optional), on listed days, on off days and on an off day's attendance. A day an applied
                      HR edit made On-Duty also gets `onDuty` (state "verified") and the "on_duty" mark.

Nothing here touches a payroll: no payroll, salary slip or figure is computed or written. `live=True` (the Sync button of the
card) re-reads each listed day from the attendance engine as it stands NOW, so an approval HR or a Department Head gave after the
payroll was generated shows up; the engine refreshes its own day verdicts the way every attendance page does, and the payroll's
figures stay exactly as generated until it is generated again.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta

from django.db.models import Q
from django.utils import timezone

from .attendance_final import compute_range_records
from .clock import FACTORY_TZ, ist_today
from .day_progress import progress_fields
from .hr_edit_marks import hr_edit_map, latest_requests, on_duty_of
from .payroll_day_marks import MARK_KEYS
from .models import (
    AttendanceDayRecord,
    AttendanceLog,
    CasualLeaveRequest,
    Holiday,
    HolidayWorkClaim,
    OnDutyPunchVerification,
    OnDutySession,
    OvertimeRecord,
)

# Where an On-Duty request stands on a day. Only "verified" may carry the day as worked.
ON_DUTY_STATES = {
    "verified": "On-Duty approved and punched",
    "punches_pending": "On-Duty approved; punches await HR",
    "no_punches": "On-Duty approved; no punches yet",
    "pending": "On-Duty request awaiting approval",
    "rejected": "On-Duty request rejected",
}

_ON_DUTY_PUNCH_SOURCE = "on_duty:approved"
_COMPENSATION_NOTE_TYPES = (
    ("sunday compensation", "sunday_compensation"),
    ("ot compensation", "ot_compensation"),
    ("compensation", "compensation"),
)


def _ist_day(moment: datetime) -> date:
    return moment.astimezone(FACTORY_TZ).date()


def _each_day(start: date, end: date):
    day = start
    while day <= end:
        yield day
        day += timedelta(days=1)


def _status_of(rec_status: str) -> str:
    """The payroll's own day vocabulary for an attendance record's status (see payroll_views._generate_staff_payroll)."""
    return {
        "present": "present",
        "half_shift": "present",
        "on_leave": "unpaid_leave",
        "holiday": "holiday",
    }.get(rec_status, "absent")


def _clock(value) -> str | None:
    return value.strftime("%H:%M") if value else None


def _compensation_type(rec_kind: str, note: str, d: date, claim_dates: set, ot_dates: set) -> str | None:
    text = (note or "").strip().lower()
    for prefix, kind in _COMPENSATION_NOTE_TYPES:
        if text.startswith(prefix):
            return kind
    if d in claim_dates:
        return "sunday_compensation"
    if d in ot_dates or rec_kind == "ot_allowance":
        return "ot_compensation"
    if rec_kind:
        return "compensation"
    return None


def _on_duty_states(employee_id: int, start: date, end: date) -> dict[date, dict]:
    """{date: {state, label, destination}} for every day an On-Duty request touches. Approved means HR gave the final
    approval (active / completed); the day only counts as worked once an On-Duty punch of the day was approved too."""
    return on_duty_states_by_employee([employee_id], start, end).get(employee_id, {})


# The On-Duty states the attendance pages count as "On Duty" that day: HR gave the final approval (the session is active
# or completed), whether or not the day's punches are verified yet. "pending" / "rejected" requests are not On Duty.
ON_DUTY_APPROVED_STATES = ("verified", "punches_pending", "no_punches")


def on_duty_states_by_employee(employee_ids, start: date, end: date) -> dict[int, dict[date, dict]]:
    """{employee id: {date: {state, label, destination}}} for every day of [start, end] an On-Duty request of one of
    `employee_ids` touches - the rules of _on_duty_states for a whole roster in three queries, whatever its size (the
    Staff / Production Attendance list, its monthly report). Read only.

    The session query is narrowed to the sessions that can touch the range (an approved session started before the range
    ends and not over before it starts; a pending / rejected request made inside it); the rules below then decide
    exactly as before."""
    ids = list(employee_ids)
    if not ids:
        return {}
    today = ist_today()
    start_dt = datetime.combine(start, datetime.min.time(), tzinfo=FACTORY_TZ)
    end_dt = datetime.combine(end + timedelta(days=1), datetime.min.time(), tzinfo=FACTORY_TZ)
    approved = (OnDutySession.STATUS_ACTIVE, OnDutySession.STATUS_COMPLETED)
    requested = (OnDutySession.STATUS_PENDING_HOD, OnDutySession.STATUS_PENDING_HR, OnDutySession.STATUS_REJECTED)
    touching = Q(status__in=approved, started_at__isnull=False, started_at__lt=end_dt) & (
        Q(status=OnDutySession.STATUS_ACTIVE)
        | Q(started_at__gte=start_dt)
        | Q(employee_ended_at__gte=start_dt)
        | Q(completed_at__gte=start_dt)
    )
    touching |= Q(status__in=requested, created_at__gte=start_dt, created_at__lt=end_dt)
    sessions = list(
        OnDutySession.objects.filter(touching, employee_id__in=ids).values(
            "employee_id",
            "status",
            "destination",
            "created_at",
            "started_at",
            "employee_ended_at",
            "completed_at",
            "approval_trail",
        )
    )
    punched = set(
        AttendanceLog.objects.filter(
            employee_id__in=ids, date__range=(start, end), source=_ON_DUTY_PUNCH_SOURCE
        ).values_list("employee_id", "date")
    )
    awaiting = set(
        OnDutyPunchVerification.objects.filter(
            employee_id__in=ids,
            punch_date__range=(start, end),
            status=OnDutyPunchVerification.STATUS_PENDING,
        ).values_list("employee_id", "punch_date")
    )
    rank = list(ON_DUTY_STATES)
    out: dict[int, dict[date, dict]] = {}

    def put(emp_id: int, day: date, state: str, destination: str) -> None:
        # the most advanced state of the day wins: verified > punches_pending > no_punches > pending > rejected
        days = out.setdefault(emp_id, {})
        if day in days and rank.index(days[day]["state"]) <= rank.index(state):
            return
        days[day] = {"state": state, "label": ON_DUTY_STATES[state], "destination": destination}

    for s in sessions:
        emp_id = s["employee_id"]
        if s["status"] in approved and s["started_at"]:
            first = _ist_day(s["started_at"])
            ended = s["employee_ended_at"] or s["completed_at"]
            last = _ist_day(ended) if ended else (today if s["status"] == OnDutySession.STATUS_ACTIVE else first)
            # the On-Duty record an approved HR attendance edit wrote (2026-11-24): the edit made the day a worked
            # On-Duty day, approved by the Department Head and HR, with no punches to wait for
            by_hr_edit = any(
                isinstance(e, dict) and e.get("via") == "attendance_correction" for e in (s.get("approval_trail") or [])
            )
            for day in _each_day(max(first, start), min(max(last, first), end)):
                if by_hr_edit or (emp_id, day) in punched:
                    put(emp_id, day, "verified", s["destination"])
                elif (emp_id, day) in awaiting:
                    put(emp_id, day, "punches_pending", s["destination"])
                else:
                    put(emp_id, day, "no_punches", s["destination"])
        elif s["status"] in (OnDutySession.STATUS_PENDING_HOD, OnDutySession.STATUS_PENDING_HR):
            day = _ist_day(s["created_at"])
            if start <= day <= end:
                put(emp_id, day, "pending", s["destination"])
        elif s["status"] == OnDutySession.STATUS_REJECTED:
            day = _ist_day(s["created_at"])
            if start <= day <= end:
                put(emp_id, day, "rejected", s["destination"])
    return out


def _holidays(start: date, end: date) -> dict[date, tuple[str, str | None]]:
    found: dict[date, tuple[str, str | None]] = {}
    for h in Holiday.objects.filter(date__range=(start, end)).order_by("id"):
        found.setdefault(h.date, (h.name, getattr(h, "holiday_type", None)))
    return found


def _view_of_record(rec) -> dict:
    """The attendance facts of one record (a stored AttendanceDayRecord or one the engine just computed)."""
    status = _status_of(rec.status)
    progress = progress_fields(rec)
    # TODAY while the shift is still running: not yet earned (as payroll counts it), shown as "In progress"
    shifts = 0.0 if progress["inProgress"] else float(rec.shifts_earned or 0)
    return {
        "status": status,
        "firstIn": _clock(rec.first_punch),
        "lastOut": _clock(rec.last_punch),
        "shifts": shifts if status == "present" else 0.0,
        **progress,
        "isLate": bool(rec.is_late),
        "isEarlyOut": bool(rec.early_leave),
        # Penalty Early Out (additive): the shift it took off is already out of `shifts`
        "isPenaltyEarlyOut": bool(getattr(rec, "penalty_early_out", False)),
        "penaltyDeduction": float(getattr(rec, "penalty_deduction", 0) or 0),
        "compensationKind": rec.compensation_kind or None,
        "compensationMinutes": int(rec.compensation_minutes or 0),
        "compensationNote": rec.compensation_note or None,
        "note": rec.late_reason or None,
    }


def calendar_extras(
    emp, start: date, end: date, days: list[dict], live: bool = False
) -> tuple[list[dict], list[dict], dict]:
    """(days, offDays, sync): `days` are the payroll's listed days with the extra keys (and, when `live`, re-read from the
    attendance engine); `offDays` the other days of the period; `sync` says whether the card is live and how many days
    differ from what the payroll counted."""
    today = ist_today()
    holidays = _holidays(start, end)
    casual = set(
        CasualLeaveRequest.objects.filter(
            employee=emp, date__range=(start, end), status=CasualLeaveRequest.STATUS_APPROVED
        ).values_list("date", flat=True)
    )
    claim_dates = set(
        HolidayWorkClaim.objects.filter(
            employee=emp,
            kind=HolidayWorkClaim.KIND_HOLIDAY_WORK,  # only Sunday / holiday work marks a worked holiday
            work_date__range=(start, end),
            status=HolidayWorkClaim.STATUS_APPROVED,
        ).values_list("work_date", flat=True)
    )
    ot_dates = set(
        OvertimeRecord.objects.filter(employee=emp, date__range=(start, end), status=OvertimeRecord.STATUS_ANNOUNCED)
        .exclude(ot_type=OvertimeRecord.OT_TYPE_ALLOWANCE)
        .values_list("date", flat=True)
    )
    on_duty = _on_duty_states(emp.id, start, end)
    edit_requests = latest_requests(emp, start, end)
    hr_edits = hr_edit_map(emp, start, end, edit_requests)
    for d, req in edit_requests.items():
        marked = on_duty_of(req)
        if marked is not None and d not in on_duty:
            on_duty[d] = marked  # an applied HR edit made the day On-Duty: it counts as a worked On-Duty day

    if live:
        last = min(end, today)
        records = {r.date: r for r in compute_range_records(emp, start, last)} if start <= last else {}
    else:
        records = {r.date: r for r in AttendanceDayRecord.objects.filter(employee=emp, date__range=(start, end))}

    listed = {str(d.get("date")) for d in days}
    differs = 0
    production = emp.employment_type == "production"

    def extras(d: date, base: dict) -> dict:
        # a payroll generated before a compensation was approved does not carry it: the attendance record does
        rec = records.get(d)
        kind = base.get("compensationKind") or (rec.compensation_kind if rec is not None else "") or ""
        note = base.get("compensationNote") or (rec.compensation_note if rec is not None else "") or ""
        return {
            "isSunday": d.weekday() == 6 and not production,
            "holidayName": holidays[d][0] if d in holidays else None,
            "casualLeave": d in casual,
            "compensationType": _compensation_type(kind, note, d, claim_dates, ot_dates),
            "onDuty": on_duty.get(d),
            # TODAY while the shift is still running (day_progress.py), from the attendance record as it stands now
            **progress_fields(rec),
        }

    for day in days:
        d = date.fromisoformat(str(day["date"])[:10])
        rec = records.get(d)
        before = (day.get("status"), day.get("shifts"))
        if live and rec is not None:
            fresh = _view_of_record(rec)
            # the production payroll stores the engine's own word for a part day ("half_shift"), which this view reads as
            # "present": the same day is not a difference (owner 2026-12-05, payroll 31307's false "1 day differ")
            status = "half_shift" if before[0] == "half_shift" and fresh["status"] == "present" else fresh["status"]
            # a day payroll counted as worked or absent follows the engine now; the payroll's own pay vocabulary is kept
            # (a manual Holiday override is paid leave in a payroll but still a holiday on the calendar)
            day.update(
                status=status,
                firstIn=fresh["firstIn"],
                lastOut=fresh["lastOut"],
                shifts=fresh["shifts"],
                compensationKind=fresh["compensationKind"],
                compensationMinutes=fresh["compensationMinutes"],
                compensationNote=fresh["compensationNote"],
            )
            if fresh["note"]:
                day["note"] = fresh["note"]
            if (day["status"], day["shifts"]) != before:
                differs += 1
            day["isLate"] = fresh["isLate"]
            day["isEarlyOut"] = fresh["isEarlyOut"]
            day["isPenaltyEarlyOut"] = fresh["isPenaltyEarlyOut"]
            day["penaltyDeduction"] = fresh["penaltyDeduction"]
        elif rec is not None:
            day["isLate"] = bool(rec.is_late)
            day["isEarlyOut"] = bool(rec.early_leave)
            day["isPenaltyEarlyOut"] = bool(getattr(rec, "penalty_early_out", False))
            day["penaltyDeduction"] = float(getattr(rec, "penalty_deduction", 0) or 0)
        else:
            day["isLate"] = "late_in" in (day.get("flags") or [])
            day["isEarlyOut"] = "early_out" in (day.get("flags") or [])
            day["isPenaltyEarlyOut"] = bool(day.get("isPenaltyEarlyOut", False))
            day["penaltyDeduction"] = float(day.get("penaltyDeduction") or 0)
        day.update(extras(d, day))
        if d in hr_edits:
            day["hrEdit"] = hr_edits[d]
            if on_duty_of(edit_requests[d]) is not None:
                held = {*(day.get("marks") or []), "on_duty"}
                day["marks"] = [k for k in MARK_KEYS if k in held]  # the marks keep their one order

    off_days: list[dict] = []
    for d in _each_day(start, end):
        if d.isoformat() in listed:
            continue
        rec = records.get(d)
        worked = rec is not None and rec.status in ("present", "half_shift")
        if d in holidays:
            kind, name = "holiday", holidays[d][0]
        elif d.weekday() == 6:
            kind, name = "weekly_off", None
        else:
            kind, name = "off", None
        entry = {"date": d.isoformat(), "kind": kind, "name": name, "attendance": None}
        if worked:
            view = _view_of_record(rec)
            entry["attendance"] = {
                "date": d.isoformat(),
                "day": d.strftime("%A"),
                "flags": [],
                "marks": [],
                "note": view["note"],
                **{
                    k: view[k]
                    for k in (
                        "status",
                        "firstIn",
                        "lastOut",
                        "shifts",
                        "isLate",
                        "isEarlyOut",
                        "isPenaltyEarlyOut",
                        "penaltyDeduction",
                    )
                },
                "compensationKind": view["compensationKind"],
                "compensationMinutes": view["compensationMinutes"],
                "compensationNote": view["compensationNote"],
                "isSunday": d.weekday() == 6,
                "holidayName": name,
                "casualLeave": d in casual,
                "compensationType": _compensation_type(
                    view["compensationKind"] or "", view["compensationNote"] or "", d, claim_dates, ot_dates
                )
                or ("sunday_compensation" if d in claim_dates else None),
                "onDuty": on_duty.get(d),
                "workedOffDay": True,
                "inProgress": view["inProgress"],
                "provisionalUntil": view["provisionalUntil"],
            }
        elif d in on_duty:
            entry["onDuty"] = on_duty[d]
        if d in hr_edits:
            entry["hrEdit"] = hr_edits[d]
            if entry["attendance"] is not None:
                entry["attendance"]["hrEdit"] = hr_edits[d]
        off_days.append(entry)

    sync = {
        "live": live,
        "syncedAt": timezone.now().isoformat() if live else None,
        "changedDays": differs if live else 0,
    }
    return days, off_days, sync
