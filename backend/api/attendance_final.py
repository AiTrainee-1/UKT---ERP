"""
Final Attendance Engine -mode-aware day computation + HR overrides
===================================================================

Produces one AttendanceDayRecord per employee per day. This table is the
single source of truth for Payroll/Salary:

  • source == "auto"   → computed from punches using the mode selected in
                          Settings (strict | simple)
  • source == "manual" → HR override; NEVER recomputed automatically

Staff. Three independent axes, identical in Simple and Strict mode (Strict
additionally tracks a fourth, unrelated lunch-return axis -see
shift_engine.py):

  • Half-Day Detection (REPLACES the old punctuality-window Full/Half/Absent
    rule entirely) → a first punch within the shift's first-half limit
    (shift start + grace + Late window + permission window + extra minutes,
    see arrival_rules.py) counts as the whole Morning Half attended; any
    punch at/after half_day_second_half_start_time (default 14:30) counts as
    the whole Evening Half attended. Both halves → Full Day (1.00); one →
    Half Day (0.50); neither → Absent (0.00). See _half_day_status.
  • Late Detection: Morning Late-In / Evening Early-Out (see
    shift_engine.morning_late_in/evening_early_out) -independently
    toggleable (PayrollSettings.morning_late_in_enabled/evening_early_out_
    enabled), judged against the shift's own start/end + grace, OR that
    day's PERMISSION-SHIFTED effective boundary when an approved, in-cap
    Morning Late-In/Evening Early-Out permission applies -see
    _permissions_for_day / _effective_shift_for_day. Where the FIRST punch
    falls on the morning arrival timeline (arrival_rules.py) decides what it
    costs, once and only once: on time; Late (Full Day, counts in the late
    pool); excused by an approved Late-In permission; after the Late window
    the quarter-shift rule (Full Day minus arrival_quarter_deduction, NOT also
    Late); or past the first-half limit, when the morning half was missed
    (Half Day from a second-half punch, Absent until then, NOT also Late).
  • Permission: 3 canonical types (EmployeePermission.TYPE_CHOICES), capped
    at PayrollSettings.permission_monthly_cap (default 3) per calendar
    month, counted earliest-first. An approved permission beyond the cap is
    still approved (HR's call, logged for audit) but does not shift any
    boundary -that day is judged against the plain shift time like an
    ordinary unexcused occurrence. Middle One-Hour never shifts a boundary,
    in or out of the cap -see PayrollSettings for the full policy write-up.

production:     1.5-shift day (works in both modes):
                • first half   08:30–12:30  → 0.50
                • second half  13:30–17:30  → 0.50
                • extra half   17:50–20:00  → 0.50
                windows configurable in PayrollSettings. Entirely separate
                from the staff rules above -no Half-Day/Late Detection/
                Permission concept applies to production.

                That is the LEGACY calculation (_compute_production). Days on/after
                ProductionShiftConfig.rules_effective_from are judged by the shift
                table in Settings -> Production shifts instead (production_shift_
                rules.py: groups, ladder, breaks, grace, night sessions); every earlier
                day keeps the legacy result so nothing already paid is re-judged.
"""

import calendar
from datetime import date as date_type, datetime, timedelta
from decimal import Decimal
from functools import lru_cache

from django.db.models import Q

from . import compensation_engine as comp
from . import compensation_rules as comp_rules
from .arrival_rules import (
    ZONE_EXCUSED, ZONE_LATE, ZONE_ON_TIME, ZONE_QUARTER, ZONE_SECOND_HALF,
    explain as explain_arrival, hhmm as arrival_hhmm, limits_for as arrival_limits_for, zone_of as arrival_zone_of,
)
from . import production_shift_rules as psr
from .clock import ist_now, ist_today
from .models import (
    AttendanceDayRecord, AttendanceLog, Attendance, CompensationDayAnnouncement, Holiday,
    LeaveRequest, PayrollSettings, ProductionShiftConfig, ProductionShiftSegment,
)
from .shift_engine import (
    _get_shift_for_date, _t2s, _s2t,
    resolve_day_punch_logs, morning_late_in, evening_early_out,
)


# ── Helpers ────────────────────────────────────────────────────────────────

def _leave_dates_for_month(emp, year: int, month: int) -> set:
    """Set of date objects covered by approved FULL-day leave in the given
    month. Half-Day Leave rows are deliberately excluded (is_half_day=False)
    -see _half_day_leave_dates_for_month below, which handles those
    separately since a half day needs to carry which half, not just
    membership in a set."""
    first = date_type(year, month, 1)
    last = date_type(year, month, calendar.monthrange(year, month)[1])
    dates = set()
    for lr in LeaveRequest.objects.filter(employee=emp, status="approved", is_half_day=False):
        try:
            s = datetime.strptime(str(lr.start_date)[:10], "%Y-%m-%d").date()
            e = datetime.strptime(str(lr.end_date)[:10], "%Y-%m-%d").date()
        except (ValueError, TypeError):
            continue
        d = max(s, first)
        while d <= min(e, last):
            dates.add(d)
            d += timedelta(days=1)
    return dates


def _half_day_leave_dates_for_month(emp, year: int, month: int) -> dict:
    """{date: "morning"|"afternoon"} for approved Half-Day Leave in the given
    month -a half-day leave is always a single day (enforced at submission),
    so this is a lookup, not a range walk like _leave_dates_for_month."""
    first = date_type(year, month, 1)
    last = date_type(year, month, calendar.monthrange(year, month)[1])
    out: dict = {}
    for lr in LeaveRequest.objects.filter(employee=emp, status="approved", is_half_day=True):
        try:
            d = datetime.strptime(str(lr.start_date)[:10], "%Y-%m-%d").date()
        except (ValueError, TypeError):
            continue
        if first <= d <= last:
            out[d] = lr.half_day_slot
    return out


def _half_cl_dates_for_month(emp, year: int, month: int) -> dict:
    """{date: {"first_half", "second_half"}} for APPROVED half-day Casual Leave in the month (staff only; a production
    employee has no Casual Leave, so no query). A full-day CL is not here: its approval writes the whole day as a paid
    manual day (casual_leave_views._write_attendance_for_cl). See _apply_half_casual_leave."""
    if emp.employment_type == "production":
        return {}
    from .models import CasualLeaveRequest

    out: dict = {}
    for d, portion in (
        CasualLeaveRequest.objects.filter(
            employee=emp, date__year=year, date__month=month, status=CasualLeaveRequest.STATUS_APPROVED,
        )
        .exclude(portion=CasualLeaveRequest.PORTION_FULL)
        .values_list("date", "portion")
    ):
        out.setdefault(d, set()).add(portion)
    return out


def _apply_half_casual_leave(computed: dict, portions, halves_attended: tuple) -> bool:
    """Approved half-day Casual Leave on a working day (owner 2026-10-31): the CL half is paid (0.50) and the OTHER half
    counts by the punches exactly as it does for a Half-Day Leave: worked -> another 0.50, so a Full Day; not worked ->
    nothing more, so a Half Day (0.50). Working the CL half itself earns nothing extra (the day is never paid twice), and
    a day the punches already made a Full Day stays one. The covered half's flag is lifted (first half: no Morning
    Late-In; second half: no Evening Early-Out). Both halves on the same date make a paid Full Day, like a full CL.
    A holiday / weekly off is left alone (it is already paid as one). `halves_attended` = (morning, evening) by the
    punches, as _half_day_status judged them. The same rule pays an approved Birthday Compensation half / full day
    (2026-11-25: compute_day_record hands in the union of both). Returns False when the day was left alone (a holiday /
    weekly off), True when the paid half (or day) was applied."""
    from .models import CasualLeaveRequest

    status = computed.get("status")
    if status not in ("present", "half_shift", "absent", "on_leave"):
        return False
    first = CasualLeaveRequest.PORTION_FIRST_HALF in portions
    second = CasualLeaveRequest.PORTION_SECOND_HALF in portions
    if first and second:
        computed.update(
            status=AttendanceDayRecord.STATUS_PRESENT, shifts_earned=Decimal("1.00"), is_half_shift=False,
            is_late=False, early_leave=False, late_reason=None,
        )
        return True
    if first:
        computed["is_late"] = False
        computed["late_reason"] = _reason_without(computed.get("late_reason"), "Morning Late-In")
    else:
        computed["early_leave"] = False
        computed["late_reason"] = _reason_without(computed.get("late_reason"), "Evening Early-Out")
    if status == AttendanceDayRecord.STATUS_PRESENT:
        return True
    morning, evening = halves_attended
    other_half_worked = evening if first else morning
    if other_half_worked:
        computed.update(status=AttendanceDayRecord.STATUS_PRESENT, shifts_earned=Decimal("1.00"), is_half_shift=False)
    else:
        computed.update(status=AttendanceDayRecord.STATUS_HALF, shifts_earned=Decimal("0.50"), is_half_shift=True)
    return True


def _birthday_comp_note(halves, birthdays) -> str:
    """The day's marker note for an approved Birthday Compensation: "Birthday compensation (birthday 12 Nov): the whole
    day paid, no leave balance used"."""
    covered = set(halves)
    if {"first_half", "second_half"} <= covered:
        what = "the whole day"
    elif "first_half" in covered:
        what = "the first half"
    else:
        what = "the second half"
    when = ", ".join(f"{b.day} {b.strftime('%b')}" for b in birthdays)
    return f"Birthday compensation (birthday {when}): {what} paid, no leave balance used"


@lru_cache(maxsize=512)
def _holiday_dates_for_month(year: int, month: int) -> set:
    """Company-wide -identical for every employee, unlike
    _leave_dates_for_month/_half_day_leave_dates_for_month above. Cached
    since compute_month_records/compute_range_records call this once per
    employee: looping a few hundred employees over a month range otherwise
    reissues the exact same query that many times (see
    attendance_report_log_sheet, the worst offender -every employee in the
    roster, every request). Holiday CRUD (leave_views.py) clears this cache
    on create/update/delete so an edit takes effect immediately rather than
    waiting for a process restart."""
    return set(
        Holiday.objects.filter(date__year=year, date__month=month)
        .values_list("date", flat=True)
    )


def _resolve_primary_source(punch_logs, has_manual: bool = False) -> str | None:
    """
    Which RAW source tag this day's attendance actually came from -for
    display only, never used in shift-value math. Biometric always wins
    whenever it contributed anything that day (never silently overridden by
    a later or lesser source, per the "don't replace biometric data" rule),
    else On-Duty, else Geo Punch, else "manual" (a manual punch or a bare
    Attendance.present=True row from the Add Attendance button). Feed the
    result through geo_attendance_views.source_label() to get the display
    label -kept as two steps so callers that just need the raw tag (e.g.
    to reuse existing source_label() call sites) don't have to reverse a
    human label back into one.
    """
    sources = {p.source for p in punch_logs}
    if any(s.startswith("biometric") for s in sources):
        return "biometric"
    if "on_duty:approved" in sources:
        return "on_duty:approved"
    if "missing_punch:approved" in sources:
        return "missing_punch:approved"
    if "geo:auto" in sources:
        return "geo:auto"
    if sources == {"auto:md"} and not has_manual:
        return "auto:md"  # only the MD department's generated punches (md_auto_attendance)
    if sources or has_manual:
        return "manual"
    return None


def _sunday(d: date_type) -> bool:
    return d.weekday() == 6


def _approved_birthday_credit(employee_id: int, d: date_type) -> bool:
    """Has this birthday already given an APPROVED benefit: a birthday credit (a claim of kind birthday), or (2026-11-25)
    an approved Birthday Compensation use placed from it (birthday_compensation.py)? Asked only for a new-rule birthday
    with no punch (a handful of rows a year), so one or two small queries then."""
    from .models import BirthdayCompensationUse, HolidayWorkClaim

    if HolidayWorkClaim.objects.filter(
        employee_id=employee_id,
        kind=HolidayWorkClaim.KIND_BIRTHDAY,
        work_date=d,
        status=HolidayWorkClaim.STATUS_APPROVED,
    ).exists():
        return True
    return BirthdayCompensationUse.objects.filter(
        employee_id=employee_id, birthday=d, status=BirthdayCompensationUse.STATUS_APPROVED
    ).exists()


def _compensation_days_by_date(date_from: date_type, date_to: date_type, settings=None) -> dict:
    """{date: [CompensationDayAnnouncement, ...]} for [date_from, date_to],
    with each announcement's explicit employee list prefetched -one round of
    queries for the whole range instead of one per employee-day. Empty when
    the Compensation feature is switched off (matches _compensation_day_for's
    own master-switch check)."""
    if settings is None:
        settings = PayrollSettings.get()
    if not settings.compensation_feature_enabled:
        return {}
    from .models import CompensationDayAnnouncement
    out: dict = {}
    for ann in CompensationDayAnnouncement.objects.filter(
        date__gte=date_from, date__lte=date_to,
    ).prefetch_related("employees"):
        out.setdefault(ann.date, []).append(ann)
    return out


def _compensation_day_for(emp, d: date_type, settings=None, prefetched=None, kinds=None):
    """
    The CompensationDayAnnouncement covering (emp, d), or None. Scoping
    (Holiday's nullable-FK convention, extended with an explicit employee
    list): an announcement applies to `emp` when either
      - `emp` is explicitly listed in `announcement.employees`, or
      - the employee list is empty AND emp's branch/department match
        whichever of `announcement.branch`/`announcement.department` are
        set (null on either axis = unscoped there).
    Announcements are rare, but this is called once per employee per day, so
    bulk callers pass `prefetched` ({date: [announcement, ...]} from
    _compensation_days_by_date, employees already prefetched) -otherwise a
    roster-wide month view issues one query per employee-day. Without it,
    it queries fresh per call (single-day callers).

    `kinds`, when given, narrows the announcements considered to those kinds
    (CompensationDayAnnouncement.kind): the attendance engine passes ("day",)
    because only a legacy Compensation Day exempts the whole day -a company-
    announced late-in / early-out WINDOW only moves one edge (see
    compensation_engine.window_times). None = any kind, which is what the
    WhatsApp alerts want: no alert is sent on a day the company announced
    anything.

    Master off-switch: PayrollSettings.compensation_feature_enabled. Checked
    here -the single choke point compute_day_record already goes through -
    so turning the Compensation feature off in Settings stops this exemption
    from applying at all, even though the CompensationDayAnnouncement rows
    themselves are left untouched in the database.
    """
    if settings is None:
        settings = PayrollSettings.get()
    if not settings.compensation_feature_enabled:
        return None
    if prefetched is not None:
        announcements = prefetched.get(d, [])
    else:
        from .models import CompensationDayAnnouncement
        announcements = CompensationDayAnnouncement.objects.filter(date=d).prefetch_related("employees")
    for ann in announcements:
        if kinds is not None and ann.kind not in kinds:
            continue
        if comp.announcement_applies(emp, ann):
            return ann
    return None


def _half_day_status(
    punch_times: list, settings, second_half_start_override=None, first_half_limit_s=None
) -> tuple:
    """
    (status, shifts_earned, is_half_shift) from punch PRESENCE alone -the
    same rule for Simple and Strict mode, replacing the old punctuality-
    window Full/Half/Absent decision entirely. A first punch within
    `first_half_limit_s` (the shift's own limit, see arrival_rules.limits_for:
    shift start + grace + Late window + permission window + extra minutes,
    inclusive, judged in whole minutes) counts as the whole Morning Half
    attended; any punch at/after half_day_second_half_start_time counts as
    the whole Evening Half attended (a lone punch that falls after the
    first-half limit and before the second half, with no other punch,
    attends neither -Absent until a second-half punch, not Half Day).
    Without a limit (an employee with no shift) the retired fixed
    half_day_first_half_end_time is used, exactly as before.

    `second_half_start_override` -a Compensation Day's `leave_until_time`
    replaces half_day_second_half_start_time as the Evening Half cutoff for
    that one day: staying through the announced early-release time still
    earns Full Day, but leaving well before it (the announcement is a
    release, not a blanket exemption) is still only a Half Day.
    """
    morning, evening = _halves_attended(
        punch_times, settings, second_half_start_override=second_half_start_override,
        first_half_limit_s=first_half_limit_s,
    )
    if morning and evening:
        return "present", Decimal("1.00"), False
    if morning or evening:
        return "half_shift", Decimal("0.50"), True
    return "absent", Decimal("0"), False


def _evening_open_until(d, shift):
    """While TODAY's shift is still running, the moment its evening edge can first be judged: the minute after the
    shift's end plus its grace (an aware datetime, IST). Until then a last punch is not yet the day's exit (a lunch
    break, someone still at work), so no Early-Out or Penalty Early Out is decided and the stored day says it is
    provisional (AttendanceDayRecord.provisional_until). None for any other day, once that moment has passed, with no
    shift, or for a shift that runs past midnight - the same window the old still-at-work rule used."""
    if d != ist_today() or shift is None or not getattr(shift, "end_time", None):
        return None
    start, end = getattr(shift, "start_time", None), shift.end_time
    if start is not None and _t2s(end) <= _t2s(start):
        return None
    grace = int(getattr(shift, "grace_period_minutes", 0) or 0)
    judge_from = _t2s(end) + grace * 60 + 60
    if _t2s(ist_now().time()) // 60 * 60 >= judge_from:
        return None
    from .clock import FACTORY_TZ

    return (datetime.combine(d, datetime.min.time()) + timedelta(seconds=judge_from)).replace(tzinfo=FACTORY_TZ)


def penalty_early_out_check(last_secs: int, shift, settings, window_early=None, applied_evening: bool = False):
    """The Penalty Early Out rule for one staff day (owner 2026-11-13), pure: (is_penalty, minutes_early, reason).

    `shift` is the day's EFFECTIVE shift (an approved in-cap Evening Early-Out permission and a company-announced
    early-out already applied: see _effective_shift_for_day / _announced_end), `last_secs` the last punch in seconds
    since the day's midnight. The reference is the shift end ("shift_end", the default) or the Early-Out deadline
    = end - grace ("deadline"); an announced early-out has no grace, so there both are the announced time. A punch
    counts as its own whole minute, like every other limit: minutes_early = reference - punch minute. Leaving MORE than
    early_out_penalty_minutes before the reference is the penalty; exactly that many minutes is not. `minutes_early`
    is returned whatever the switch says (0 when the punch is at or after the reference); a shift that runs past
    midnight is never judged here (as with Evening Early-Out, its evening is the next morning)."""
    if shift is None or not getattr(shift, "end_time", None):
        return False, 0, None
    start = getattr(shift, "start_time", None)
    if start is not None and _t2s(shift.end_time) <= _t2s(start):
        return False, 0, None
    grace_s = int(getattr(shift, "grace_period_minutes", 0) or 0) * 60
    deadline_s = _t2s(shift.end_time) - grace_s
    end_s = deadline_s if window_early is not None else deadline_s + grace_s
    from_deadline = getattr(settings, "early_out_penalty_from", "shift_end") == "deadline"
    ref_s = deadline_s if from_deadline else end_s
    minutes_early = max(0, (ref_s - last_secs // 60 * 60) // 60)
    threshold = max(0, int(getattr(settings, "early_out_penalty_minutes", 75) or 0))
    if not getattr(settings, "early_out_penalty_enabled", False) or minutes_early <= threshold:
        return False, minutes_early, None
    if window_early is not None:
        what = "the company-announced early-out"
    elif from_deadline:
        what = "the Early-Out deadline (shift end - grace)"
    else:
        what = "the shift end"
    if applied_evening and window_early is None:
        what += " moved earlier by an approved Evening Early-Out permission"
    deduction = early_out_penalty_deduction(settings)
    return True, minutes_early, (
        f"Penalty Early Out: last punch {arrival_hhmm(last_secs)} is {minutes_early} min before {what} "
        f"{arrival_hhmm(ref_s)} (more than {threshold} min): {deduction:.2f} shift deducted"
    )


def early_out_half_day_check(last_secs: int, shift, settings, window_early=None, applied_evening: bool = False):
    """Early exit = Half Day (owner 2026-11-30), pure: (is_half_day, minutes_early, reason).

    A staff day whose last punch is BEFORE settings.early_out_half_day_before (16:30) and before the day's effective
    end is a Half Day (0.50 shift) instead of a Penalty Early Out; leaving at / after that time but still early keeps the
    Penalty Early Out (penalty_early_out_check). `shift` is the day's EFFECTIVE shift (an approved in-cap Evening
    Early-Out permission or a company-announced early-out already applied), `last_secs` the last punch in seconds since
    the day's midnight; a punch counts as its own whole minute (16:29:59 is before 16:30, 16:30:10 is not). Works
    whatever the Penalty Early Out switch says; an empty time switches it off. A shift that runs past midnight is never
    judged here, as with the penalty."""
    cutoff = getattr(settings, "early_out_half_day_before", None)
    if not cutoff or shift is None or not getattr(shift, "end_time", None):
        return False, 0, None
    start = getattr(shift, "start_time", None)
    if start is not None and _t2s(shift.end_time) <= _t2s(start):
        return False, 0, None
    # the effective end, exactly as penalty_early_out_check measures it: an announced early-out has no grace
    grace_s = int(getattr(shift, "grace_period_minutes", 0) or 0) * 60
    end_s = _t2s(shift.end_time) - grace_s if window_early is not None else _t2s(shift.end_time)
    punch_s = last_secs // 60 * 60
    cutoff_s = _t2s(cutoff)
    if punch_s >= cutoff_s or punch_s >= end_s:
        return False, 0, None
    minutes_early = (end_s - punch_s) // 60
    if window_early is not None:
        what = "the company-announced early-out"
    elif applied_evening:
        what = "the shift end moved earlier by an approved Evening Early-Out permission"
    else:
        what = "the shift end"
    return True, minutes_early, (
        f"Half Day for leaving early: last punch {arrival_hhmm(last_secs)} is before {arrival_hhmm(cutoff_s)} "
        f"({minutes_early} min before {what} {arrival_hhmm(end_s)}), so the day counts as a Half Day (0.50 shift) "
        "instead of a Penalty Early Out"
    )


def early_out_penalty_deduction(settings) -> Decimal:
    """The shift a Penalty Early Out takes off its day, kept between 0 and 1."""
    raw = getattr(settings, "early_out_penalty_deduction", Decimal("0.25"))
    return max(Decimal("0"), min(Decimal("1"), Decimal(str(raw if raw is not None else "0.25"))))


def _halves_attended(
    punch_times: list, settings, second_half_start_override=None, first_half_limit_s=None
) -> tuple[bool, bool]:
    """(morning half attended, evening half attended) by punch PRESENCE alone -the rule _half_day_status turns into a
    status (see its docstring)."""
    if not punch_times:
        return False, False
    second_start_s = _t2s(second_half_start_override or settings.half_day_second_half_start_time)
    # A punch is a clock time or, for one reattributed from the next calendar date (a 01:00 exit
    # is this working day's 25:00), already a count of seconds since this day's midnight.
    secs = [t if isinstance(t, int) else _t2s(t) for t in punch_times]
    if first_half_limit_s is None:
        first_end_s = _t2s(settings.half_day_first_half_end_time)
        morning = any(s < first_end_s for s in secs)
    else:
        morning = min(secs) // 60 * 60 <= first_half_limit_s
    evening = any(s >= second_start_s for s in secs)
    return morning, evening


def half_period(rec, settings) -> str | None:
    """Which half a Half Shift day was worked: "morning" (they came in time for the first half but no second-half
    punch followed), "evening" (they arrived after the first-half limit), or None when it is not a half shift or the
    record has no first punch. Records computed by the arrival timeline say so themselves (arrival_zone); a manual
    or older record falls back to the retired fixed cut-off, as before."""
    if rec is None or rec.status != AttendanceDayRecord.STATUS_HALF:
        return None
    zone = getattr(rec, "arrival_zone", "") or ""
    if zone == ZONE_SECOND_HALF:
        return "evening"
    if zone:
        return "morning"
    if rec.first_punch is None:
        return None
    return "morning" if rec.first_punch < settings.half_day_first_half_end_time else "evening"


def infer_permission_type(permission_time, shift):
    """
    Best-effort permission type for a request saved with none -clients from before the rewrite
    (the employee web app, older backends) never sent one. The requested clock time is compared
    with the shift's own edges: within 90 minutes of the start (and nearer to it) is a Morning
    Late-In, within 90 minutes of the end an Evening Early-Out, anything else a Middle One-Hour
    Permission. None when there is not enough to go on (no time, or no shift that day).
    """
    from .models import EmployeePermission

    if permission_time is None or shift is None:
        return None
    t = _t2s(permission_time)
    start = _t2s(shift.start_time)
    end = _t2s(shift.end_time)
    if end <= start:  # overnight shift
        end += 86400
        if t < start:
            t += 86400
    d_start, d_end = abs(t - start), abs(end - t)
    window = 90 * 60
    if d_start <= window and d_start <= d_end:
        return EmployeePermission.TYPE_MORNING_LATE_IN
    if d_end <= window:
        return EmployeePermission.TYPE_EVENING_EARLY_OUT
    return EmployeePermission.TYPE_MIDDLE_PERMISSION


def _permission_kind(perm, shift_fn):
    """Canonical type of a permission row: its own (either spelling), else inferred from its time.
    `shift_fn` is a zero-arg callable so the shift is only looked up when inference is needed."""
    return perm.type_key or infer_permission_type(perm.permission_time, shift_fn() if shift_fn else None)


def permission_cap_status(perm, cap: int) -> str:
    """
    "within_cap" | "excess" for an APPROVED EmployeePermission -its position
    (earliest-first by date, id) among that employee's approved permissions
    in its own calendar month, against PayrollSettings.permission_monthly_
    cap. "not_applicable" for a pending/rejected one, which never shifts
    anything regardless of position. One COUNT query per call -list endpoints
    use bulk_permission_cap_status instead.
    """
    if perm.status != "approved":
        return "not_applicable"
    from .models import EmployeePermission
    earlier = EmployeePermission.objects.filter(
        employee_id=perm.employee_id, status="approved",
        date__year=perm.date.year, date__month=perm.date.month,
    ).filter(Q(date__lt=perm.date) | Q(date=perm.date, id__lt=perm.id)).count()
    return "within_cap" if earlier < max(0, cap) else "excess"


def bulk_permission_cap_status(perms, cap: int) -> dict:
    """{permission.id: "within_cap" | "excess" | "not_applicable"} for many permissions at once -
    one query for the whole batch instead of one COUNT per row (the HR permission list can hold
    thousands). Same ordering rule as permission_cap_status."""
    from .models import EmployeePermission

    perms = list(perms)
    out = {p.id: "not_applicable" for p in perms}
    approved = [p for p in perms if p.status == "approved"]
    if not approved:
        return out
    lo = min(p.date for p in approved).replace(day=1)
    hi_d = max(p.date for p in approved)
    hi = hi_d.replace(day=calendar.monthrange(hi_d.year, hi_d.month)[1])
    order: dict = {}
    for pid, eid, pd in EmployeePermission.objects.filter(
        employee_id__in={p.employee_id for p in approved}, status="approved", date__gte=lo, date__lte=hi,
    ).order_by("date", "id").values_list("id", "employee_id", "date"):
        order.setdefault((eid, pd.year, pd.month), []).append(pid)
    limit = max(0, cap)
    for p in approved:
        ids = order.get((p.employee_id, p.date.year, p.date.month), [])
        idx = ids.index(p.id) if p.id in ids else len(ids)
        out[p.id] = "within_cap" if idx < limit else "excess"
    return out


def _permissions_for_day(emp, d: date_type, cap: int, prefetch=None, shift_fn=None):
    """
    [(permission, kind, in_cap), ...] for EVERY approved EmployeePermission of (emp, d), lowest id
    first -staff only. An employee may legitimately hold a Morning Late-In AND an Evening
    Early-Out (and a Middle one) on the same day, so this returns them all -it used to keep only
    the last-updated one and silently ignore the rest.

    `kind` is the canonical type slug (either stored spelling is accepted; an untyped legacy row
    is inferred from its time -see infer_permission_type), or None when it cannot be determined
    -such a row shifts nothing but still counts toward the monthly cap. `in_cap` is whether it is
    one of the first `cap` approved permissions that calendar month, counted earliest-first by
    (date, id) -see PayrollSettings.permission_monthly_cap. Pending/rejected permissions are never
    returned (only "approved" rows are looked up), so they never shift a boundary.

    `prefetch`, when given, may contain "approved_permissions_by_date" ({date: [EmployeePermission,
    ...]}; a bare EmployeePermission per date is tolerated) and "approved_permissions_this_month"
    ({(year, month): [(date, id), ...]}, spanning the FULL calendar month(s) touched even when the
    caller's own range is narrower -cap position is always judged against the whole month).
    Falls back to fresh queries when omitted.
    """
    from .models import EmployeePermission

    prefetched = prefetch.get("approved_permissions_by_date") if prefetch else None
    if prefetched is not None:
        got = prefetched.get(d)
        perms = list(got) if isinstance(got, (list, tuple)) else ([got] if got is not None else [])
    else:
        perms = list(EmployeePermission.objects.filter(employee=emp, date=d, status="approved"))
    if not perms:
        return []
    perms.sort(key=lambda p: p.id)

    prefetched_month = prefetch.get("approved_permissions_this_month") if prefetch else None
    if prefetched_month is not None:
        ordered = prefetched_month.get((d.year, d.month), [])

        def earlier_count(p):
            return sum(1 for pd, pid in ordered if (pd, pid) < (d, p.id))
    else:
        month_qs = EmployeePermission.objects.filter(
            employee=emp, status="approved", date__year=d.year, date__month=d.month,
        )

        def earlier_count(p):
            return month_qs.filter(Q(date__lt=d) | Q(date=d, id__lt=p.id)).count()

    limit = max(0, cap)
    return [(p, _permission_kind(p, shift_fn), earlier_count(p) < limit) for p in perms]


def _effective_shift_for_day(shift, comp_day, day_perms):
    """
    Build this day's EFFECTIVE shift for Late Detection: a copy of `shift`
    with a Compensation Day's `leave_until_time` (end time) applied first,
    then, for each approved IN-CAP Morning Late-In / Evening Early-Out
    permission, that permission's fixed 60-minute boundary shift on top (one
    shift per edge, however many such permissions the day holds). Returns
    (effective_shift, applied_morning, applied_evening). Middle One-Hour never
    shifts anything. An Evening Early-Out permission is skipped (not applied)
    on a day that already has a Compensation Day end-time release -both would
    otherwise adjust the same end_time, and Compensation Day's "never
    penalized" release already takes precedence; Morning Late-In is
    unaffected by this since it only ever touches start_time.
    """
    from copy import copy
    from .models import EmployeePermission

    if shift is None:
        return None, False, False
    effective = shift
    comp_end_override = comp_day.leave_until_time if (comp_day and comp_day.leave_until_time) else None
    if comp_end_override:
        effective = copy(effective)
        effective.end_time = comp_end_override

    shift_secs = EmployeePermission.FIXED_DURATION_MINUTES * 60
    applied_morning = applied_evening = False
    for _perm, kind, in_cap in day_perms:
        if not in_cap:
            continue
        if kind == EmployeePermission.TYPE_MORNING_LATE_IN and not applied_morning:
            effective = copy(effective)
            effective.start_time = _s2t(_t2s(effective.start_time) + shift_secs)
            applied_morning = True
        elif kind == EmployeePermission.TYPE_EVENING_EARLY_OUT and not applied_evening and not comp_end_override:
            effective = copy(effective)
            effective.end_time = _s2t(max(0, _t2s(effective.end_time) - shift_secs))
            applied_evening = True
    return effective, applied_morning, applied_evening


def _announced_start(shift, when):
    """A copy of `shift` whose Morning Late-In deadline is exactly `when`: a company-announced late-in. Staff may arrive
    up to `when` and the shift's own start AND grace do not apply (zero grace), so every later boundary (the Late window,
    the quarter-shift and first-half limits) is measured from `when`. Grace is one number for both edges of a shift, so
    the start is moved back by it: deadline = (when - grace) + grace."""
    from copy import copy

    moved = copy(shift)
    moved.start_time = _s2t(_t2s(when) - (shift.grace_period_minutes or 0) * 60)
    return moved


def _announced_end(shift, when):
    """A copy of `shift` whose Evening Early-Out deadline is exactly `when`: a company-announced early-out. Staff may leave
    from `when` on and the shift's own end AND grace do not apply: deadline = (when + grace) - grace."""
    from copy import copy

    moved = copy(shift)
    moved.end_time = _s2t(_t2s(when) + (shift.grace_period_minutes or 0) * 60)
    return moved


def _relaxing_windows(shift, win_late, win_early):
    """The company-announced windows (compensation_engine.window_times) that actually RELAX `shift`.

    window_times picks the day's windows without looking at the employee's own shift, and an announcement covers every
    staff member (the default scope) whatever shift they are on. A window is a concession, never a tightening, so for one
    employee: a late-in time at or before their own on-time limit (shift start + grace) is ignored, and so is an early-out
    time at or after their own leaving limit (shift end - grace). Applying either would make the day STRICTER than no
    announcement at all: a 10:00-shift employee arriving 10:00 would be Late against a 09:30 window, and a 06:00-14:00
    employee leaving at 14:00 would be an Early-Out with the Evening-Half cut-off pushed past their whole day. What is
    left is applied exactly as before, so the verdict, the notes and the marker follow one decision.
    Returns (win_late, win_early), each None when it does not apply to this shift."""
    if shift is None:
        return None, None
    grace = (shift.grace_period_minutes or 0) * 60
    if win_late is not None and _t2s(win_late) <= _t2s(shift.start_time) + grace:
        win_late = None
    if win_early is not None and _t2s(win_early) >= _t2s(shift.end_time) - grace:
        win_early = None
    return win_late, win_early


def _start_plus(shift, minutes: int):
    """A copy of `shift` that starts `minutes` later: the Type 1 next-day allowance. Its own grace still applies on top."""
    from copy import copy

    moved = copy(shift)
    moved.start_time = _s2t(_t2s(shift.start_time) + minutes * 60)
    return moved


def penalty_early_out_json(rec) -> dict:
    """The additive Penalty Early Out keys of one day (a stored or just-computed AttendanceDayRecord; None = no record):
    whether it was one, the shift it took off (already out of shiftsCompleted / shifts earned), and how many minutes
    early the last punch was on an Early-Out or Penalty Early Out day."""
    return {
        "isPenaltyEarlyOut": bool(getattr(rec, "penalty_early_out", False)) if rec is not None else False,
        "penaltyDeduction": float(getattr(rec, "penalty_deduction", 0) or 0) if rec is not None else 0.0,
        "earlyOutMinutes": int(getattr(rec, "early_out_minutes", 0) or 0) if rec is not None else 0,
    }


def compensation_marker_json(rec) -> dict:
    """What compensation shaped a day (AttendanceDayRecord.compensation_kind / _minutes / _note) as the camelCase keys
    every attendance endpoint returns (None = no record). `compensationKind` is null, "ot_allowance", "window_late_in",
    "window_early_out", "birthday" or "relaxation"; `compensationMinutes` the allowance minutes the arrival used."""
    kind = getattr(rec, "compensation_kind", "") or ""
    note = getattr(rec, "compensation_note", "") or ""
    return {
        "compensationKind": kind or None,
        "compensationMinutes": int(getattr(rec, "compensation_minutes", 0) or 0),
        "compensationNote": note or None,
    }


def permission_flags_json(rec) -> dict:
    """
    The Late Detection / Permission flags of an AttendanceDayRecord (None = no record) as the
    camelCase keys every attendance endpoint returns -built in ONE place so no endpoint can drift.
    The compensation marker keys (compensationKind / compensationMinutes / compensationNote, see
    compensation_marker_json) ride along, so every endpoint that already spreads this shows them too.

    Two generations of keys are emitted on purpose:
      * current: morningPermissionApplied / eveningPermissionApplied (an approved, in-cap Morning
        Late-In / Evening Early-Out permission shifted that edge today), morningPermissionExcess /
        eveningPermissionExcess (approved but beyond the monthly cap, so it did NOT shift the edge)
        and middlePermissionToday.
      * DEPRECATED, kept for the installed employee mobile app and the deployed employee web app,
        which still read them: permissionMorning / permissionDeparture (+ the *WithRequest twins),
        permissionZoneCount, permissionEscalatedToHalfShift. They mirror the current flags: a
        permission that shifted an edge always had a request behind it. Remove once no supported
        client version reads them.
    """
    if rec is None:
        applied_m = applied_e = False
        excess_m = excess_e = middle = False
        afternoon = False
    else:
        applied_m = bool(rec.morning_permission_applied)
        applied_e = bool(rec.evening_permission_applied)
        excess_m = bool(rec.morning_permission_excess)
        excess_e = bool(rec.evening_permission_excess)
        middle = bool(rec.middle_permission_today)
        afternoon = bool(rec.permission_afternoon)
    return {
        "morningPermissionApplied": applied_m,
        "eveningPermissionApplied": applied_e,
        "morningPermissionExcess": excess_m,
        "eveningPermissionExcess": excess_e,
        "middlePermissionToday": middle,
        # ── DEPRECATED aliases (see docstring) ──
        "permissionMorning": applied_m,
        "permissionMorningWithRequest": applied_m,
        "permissionDeparture": applied_e,
        "permissionDepartureWithRequest": applied_e,
        "permissionZoneCount": int(applied_m) + int(applied_e) + int(afternoon),
        "permissionEscalatedToHalfShift": False,
        **compensation_marker_json(rec),
    }


def day_calendar_facts(emp, year: int, month: int) -> tuple[dict, set]:
    """What the employee calendar needs to colour a month beyond each day's attendance verdict:
    ({date: (holiday name, holiday type)} for the declared holidays of the month, {dates of APPROVED Casual Leave}).
    Two queries for the whole month. Holidays are company-wide here, exactly as the attendance engine reads them
    (``_holiday_dates_for_month``); an approved Casual Leave day is stored as a Present day, so only this tells it apart."""
    from .models import CasualLeaveRequest

    holidays: dict = {}
    for h in Holiday.objects.filter(date__year=year, date__month=month).order_by("id"):
        holidays.setdefault(h.date, (h.name, h.holiday_type))
    # {date: "full" | "first_half" | "second_half"} -a dict, so `d in casual` still reads as the set it used to be. Two
    # halves on one date are that date's full day.
    casual: dict = {}
    for d, portion in CasualLeaveRequest.objects.filter(
        employee=emp, date__year=year, date__month=month, status=CasualLeaveRequest.STATUS_APPROVED
    ).values_list("date", "portion"):
        held = casual.get(d)
        casual[d] = portion if held is None or held == portion else CasualLeaveRequest.PORTION_FULL
    return holidays, casual


def day_kind_json(emp, d: date_type, holidays: dict, casual: set) -> dict:
    """The additive calendar keys of one day (past or future), by the engine's own rule: a declared holiday, else a
    Sunday for everyone except production (who work Sundays), is a day off. A declared holiday on a Sunday is the
    holiday. ``dayKind`` is "holiday" | "weekly_off" | None -the day's attendance ``status`` is untouched, so a person
    who worked that day still shows as present."""
    kind = name = htype = None
    if d in holidays:
        kind = "holiday"
        name, htype = holidays[d]
    elif _sunday(d) and emp.employment_type != "production":
        kind = "weekly_off"
    return {
        "dayKind": kind,
        "holidayName": name,
        "holidayType": htype,
        "isCasualLeave": d in casual,
        # added 2026-10-31: "full" | "first_half" | "second_half" on an approved Casual Leave day, else None
        "casualLeavePortion": casual.get(d) if isinstance(casual, dict) else ("full" if d in casual else None),
    }


def late_pool_summary(records, approved_permission_count: int, settings, counted_dates=None) -> dict:
    """
    THE one Late Detection pool for a month -payroll, MonthlyShiftSummary and the employee
    shift-stats screen all call this, so they can never disagree about a deduction.

    Three kinds of occurrence share one pool (settings.late_free_allowance free, the rest priced
    by the late-deduction slabs):
      * Morning Late-In days     (r.is_late)
      * Evening Early-Out days   (r.early_leave -only ever set while that detection is enabled)
      * Excess permissions       (approved permissions beyond permission_monthly_cap that month)
    A day whose late/early flag comes with an EXCESS permission on the same edge is one occurrence,
    not two: the excess permission is that occurrence (it did not shield the day, so the day was
    judged against the plain shift time), and it is already in the excess count.

    PERMISSION PRICING (PayrollSettings.permission_pricing_enabled, staff only, OFF by default).
      OFF  everything above, to the letter: the excess permissions are part of the pool and the keys
           `permission_*` below are all zero.
      ON   the excess permissions LEAVE the late pool (pool = late-in + early-out only) and are priced on
           their own: the first permission_free_allowance of them are free, the rest are `permission_billable`
           (priced by permission_deduction_slabs, see payroll_views.late_pool_pricing).
           The one-incident rule still holds, so nothing is ever deducted twice: a flagged day whose excess
           permission is on the SAME edge counts in the late pool (`late_in` / `early_out` then include it) and that
           permission is "absorbed": it is not priced again. So with `excess` = approved - cap and `same_edge` =
           the flagged day-edges that carry an excess permission on that edge:
               permission_absorbed = min(excess, same_edge)
               permission_pool     = excess - permission_absorbed     (the permissions priced on their own)
           and  pool total + permission_pool == the pool total of the OFF formula  (same incidents, split in two).
           Like today, the excess count is the whole calendar month and every type (it is not narrowed to working
           or present days); only the same-edge test looks at the day records, so a flagged day outside
           `counted_dates` (a Sunday, an absent day) absorbs nothing and its excess permission stays priced.

    `records`: the month's AttendanceDayRecords; only present / half-shift days are looked at.
    `counted_dates`: optional set of dates to restrict to (payroll passes its working days).
    Returns plain ints / one bool; callers add their own pricing.
    `excess_permissions` is always the plain fact max(0, approved - cap), in both modes.
    """
    late_in = early_out = 0
    edge_in = edge_out = 0  # flagged day-edges that carry an excess permission on that same edge
    for r in records:
        if counted_dates is not None and r.date not in counted_dates:
            continue
        if r.status not in ("present", "half_shift"):
            continue
        if r.is_late:
            if r.morning_permission_excess:
                edge_in += 1
            else:
                late_in += 1
        if r.early_leave:
            if r.evening_permission_excess:
                edge_out += 1
            else:
                early_out += 1
    same_edge = edge_in + edge_out
    cap = max(0, int(getattr(settings, "permission_monthly_cap", 3) or 0))
    excess = max(0, int(approved_permission_count or 0) - cap)
    free = max(0, int(getattr(settings, "late_free_allowance", 3) or 0))

    pricing = bool(getattr(settings, "permission_pricing_enabled", False))
    if not pricing:
        total = late_in + early_out + excess
        absorbed = permission_pool = permission_free_used = permission_billable = 0
    else:
        # Each excess permission is one incident. The ones on a flagged day-edge are that day's lateness (they stay in
        # the late pool as the late-in / early-out they are); only the rest are priced on their own. `absorbed` never
        # exceeds the excess count, so a stale day record can not make the same incident count twice.
        absorbed = min(excess, same_edge)
        permission_pool = excess - absorbed
        take_in = min(edge_in, absorbed)
        late_in += take_in
        early_out += min(edge_out, absorbed - take_in)
        total = late_in + early_out
        permission_free = max(0, int(getattr(settings, "permission_free_allowance", 0) or 0))
        permission_free_used = min(permission_pool, permission_free)
        permission_billable = max(0, permission_pool - permission_free)
    return {
        "late_in": late_in,
        "early_out": early_out,
        "excess_permissions": excess,
        "total": total,
        "free_used": min(total, free),
        "billable": max(0, total - free),
        # ── Permission pricing (additive; every one is 0 / False while the switch is off) ──
        "permission_pricing": pricing,
        "same_edge": same_edge,
        "permission_absorbed": absorbed,
        "permission_pool": permission_pool,
        "permission_free_used": permission_free_used,
        "permission_billable": permission_billable,
    }


def _reason_without(reason, prefix: str):
    """`reason` (the "; "-joined explanation built for a day) minus the parts that start with `prefix`;
    None when nothing is left."""
    if not reason:
        return None
    kept = [part for part in reason.split("; ") if not part.startswith(prefix)]
    return "; ".join(kept) or None


def _late_basis_notes(
    shift, comp_day, applied_morning: bool, applied_evening: bool,
    window_late=None, window_early=None, allowance_minutes: int = 0,
) -> dict:
    """
    Plain-language account of how each Late Detection boundary was built for the day, echoed into
    the reason text ("... is after 09:40 (shift start 08:30 + 60 min Morning Late-In permission +
    10 min grace)") so HR can read the exact rule back to an employee who asks why they were
    flagged. `shift` is the REAL assigned shift, not the permission-adjusted copy.

    `window_late` / `window_early` (a time) are a company-announced late-in / early-out for the day: that time
    replaces the shift's own start / end and grace as the basis. `allowance_minutes` is a Type 1 next-day allowance the
    arrival used, added to the start.
    """
    from .models import EmployeePermission

    if shift is None:
        return {}
    grace = shift.grace_period_minutes or 0
    perm_min = EmployeePermission.FIXED_DURATION_MINUTES

    if window_late is not None:
        morning = f"company-announced late-in {window_late.strftime('%H:%M')}, no grace"
    else:
        morning = f"shift start {shift.start_time.strftime('%H:%M')}"
    if applied_morning:
        morning += f" + {perm_min} min Morning Late-In permission"
    if allowance_minutes:
        morning += f" + {allowance_minutes} min OT late-in allowance"
    if window_late is None and grace:
        morning += f" + {grace} min grace"

    if comp_day is not None and comp_day.leave_until_time:
        evening = f"compensation-day release {comp_day.leave_until_time.strftime('%H:%M')}"
        no_grace = False
    elif window_early is not None:
        evening = f"company-announced early-out {window_early.strftime('%H:%M')}, no grace"
        no_grace = True
    else:
        evening = f"shift end {shift.end_time.strftime('%H:%M')}"
        no_grace = False
    if applied_evening:
        evening += f" - {perm_min} min Evening Early-Out permission"
    if grace and not no_grace:
        evening += f" - {grace} min grace"
    return {"morning": morning, "evening": evening}


# ── Staff: simple mode ─────────────────────────────────────────────────────

def _compute_staff_simple(emp, d, punch_times, settings, shift, notes=None, punch_secs=None):
    """
    Late Detection fields for a staff day in simple mode -status/
    shifts_earned/is_half_shift are NOT decided here (see _half_day_status,
    called once by compute_day_record for both modes uniformly). `shift` is
    the day's EFFECTIVE shift, already adjusted by the caller for a
    Compensation Day and/or an in-cap Permission (see
    _effective_shift_for_day) -this function only ever compares against it
    directly, with no permission-awareness of its own. `notes` ({"morning":
    ..., "evening": ...}) is the caller's plain-language account of how each
    boundary was built, echoed into the reason text.
    """
    if not punch_times:
        return {}
    notes = notes or {}
    first = punch_times[0]
    last = punch_times[-1] if len(punch_times) > 1 else None

    is_late = False
    early_leave = False
    late_reasons: list[str] = []
    if shift and settings.morning_late_in_enabled:
        is_late, reason = morning_late_in(first, shift, basis=notes.get("morning"))
        if reason:
            late_reasons.append(reason)
    if shift and last and settings.evening_early_out_enabled:
        early_leave, reason = evening_early_out(
            last, shift, basis=notes.get("evening"),
            punch_secs=punch_secs[-1] if punch_secs else None,
        )
        if reason:
            late_reasons.append(reason)

    return {
        "is_late": is_late, "early_leave": early_leave,
        "late_reason": "; ".join(late_reasons) if late_reasons else None,
        "first_punch": first, "last_punch": last,
    }


# ── Staff: strict mode (reuse 4-punch engine result) ───────────────────────

def _compute_staff_strict(emp, d, punch_logs, punch_times, assignments=None, settings=None,
                           shift=None, has_permission: bool = False, permission_time=None, notes=None):
    """Same Late Detection axes as simple mode (via the shared shift_engine
    helpers), plus the untouched strict-mode lunch-return ("Night Late")
    axis. `shift` -see _compute_staff_simple's docstring; passed through
    verbatim as `shift_override` so both modes judge the exact same
    effective boundary. `has_permission`/`permission_time` only feed the
    lunch-return axis's own (unrelated) "with request" label."""
    from .shift_engine import compute_daily_shift_log
    if not punch_times:
        return {}
    log = compute_daily_shift_log(
        emp, d, punch_logs, assignments=assignments,
        has_permission=has_permission, permission_time=permission_time,
        settings=settings, shift_override=shift, reason_notes=notes,
    )
    return {
        "is_late": bool(log.late_morning),
        "early_leave": bool(getattr(log, "early_leave", False)),
        "late_afternoon": getattr(log, "late_afternoon", False),
        "permission_afternoon": getattr(log, "permission_afternoon", False),
        "permission_afternoon_with_request": getattr(log, "permission_afternoon_with_request", False),
        "late_reason": log.late_reason,
        "first_punch": log.punch1,
        "last_punch": log.punch4 or (punch_times[-1] if len(punch_times) > 1 else None),
    }


# ── Production: dynamic shift-segment day ───────────────────────────────────
#
# Default 4-punch day (8:30 arrival / 12:45 lunch-out / 13:30 lunch-return /
# 20:00 departure) is scored against an ordered list of ProductionShiftSegment
# rows. Each segment is credited when a continuous worked span covers it
# (within the configured grace). With 4 punches the day splits into a morning
# span and an afternoon span; with any other punch count a single first→last
# span is used instead, so a bare arrival+departure without a lunch punch
# still earns credit for every segment it fully covers. Punches beyond the
# fourth extend the afternoon span rather than adding a third one.

def _as_time(v):
    """TimeField defaults may still be raw strings on a freshly-created row
    (before the next DB round-trip parses them) -normalize defensively."""
    if isinstance(v, str):
        return datetime.strptime(v[:5], "%H:%M").time()
    return v


def _production_spans(punch_times):
    # punch_times[-1] rather than [3] for the afternoon close: with exactly
    # four punches these are the same value, but Office Geo Punch no longer
    # caps the day at four, and a 6-punch day scored to index 3 would end the
    # afternoon span at a mid-shift break and silently drop segment credit
    # the employee actually earned. Last punch = end of day, at any count.
    if len(punch_times) >= 4:
        return [(punch_times[0], punch_times[1]), (punch_times[2], punch_times[-1])]
    if len(punch_times) >= 2:
        return [(punch_times[0], punch_times[-1])]
    return []


def _compute_production(emp, d, punch_times, settings, config=None, segments=None):
    if not punch_times:
        return {"status": "absent", "shifts_earned": Decimal("0")}

    if config is None:
        config = ProductionShiftConfig.get()
    if segments is None:
        segments = list(ProductionShiftSegment.objects.filter(is_active=True))

    first = punch_times[0]
    last = punch_times[-1] if len(punch_times) > 1 else None

    spans = _production_spans(punch_times)
    grace = (config.grace_minutes or 10) * 60

    def covered(seg) -> bool:
        # Arrival may be up to `grace` late, departure up to `grace` early,
        # and the segment is still credited in full.
        latest_ok_start = _t2s(_as_time(seg.start_time)) + grace
        earliest_ok_end = _t2s(_as_time(seg.end_time)) - grace
        return any(_t2s(s) <= latest_ok_start and _t2s(e) >= earliest_ok_end for s, e in spans)

    shifts = Decimal("0")
    for seg in segments:
        if covered(seg):
            shifts += Decimal(str(seg.shift_value))

    max_possible = sum((Decimal(str(s.shift_value)) for s in segments), Decimal("0"))
    if max_possible <= 0:
        max_possible = Decimal("1.50")
    if shifts == 0 and spans:
        # Punched in/out but matched no configured segment window → minimal credit for showing up
        shifts = Decimal("0.25")
    shifts = min(shifts, max_possible)

    is_late = _t2s(first) > _t2s(_as_time(config.punch1_time)) + grace
    early_leave = last is not None and _t2s(last) < _t2s(_as_time(config.punch4_time)) - grace
    is_half = shifts <= (max_possible / 2)

    return {
        "status": "half_shift" if is_half else "present",
        "is_late": is_late,
        "is_half_shift": is_half,
        "early_leave": early_leave,
        "shifts_earned": shifts,
        "first_punch": first,
        "last_punch": last,
    }


# ── Production: the shift-table rules (production_shift_rules.py) ───────────

_UNSET = object()


def _production_rules_in_force(d: date_type, prod_config, prefetch):
    """The RuleSet when the shift-table rules judge production day `d`, else None (the legacy calculation).

    A bulk caller (compute_month_records / compute_range_records / production_prefetch_for_day) decides once for its
    whole range and hands the answer down as prefetch["prod_ruleset"]; anybody else is judged from the config row, and
    the ruleset is loaded (three queries, remembered on the config object) only when the date really is in force."""
    ruleset = prefetch.get("prod_ruleset", _UNSET)
    if ruleset is _UNSET:
        config = prod_config if prod_config is not None else ProductionShiftConfig.get()
        return psr.rules_for_day(config, d)
    return ruleset if ruleset is not None and ruleset.applies(d) else None


class _PunchWindow:
    """{date: [(seconds since that date's midnight, AttendanceLog)]} for production_shift_rules, built lazily from
    {date: [AttendanceLog]}; the shift day being resolved may be replaced by the logs the caller already holds."""

    def __init__(self, window, day=None, own_logs=None):
        self._window = window
        self._day = day
        self._own = own_logs
        self._cache: dict = {}

    def get(self, k, default=None):
        if k not in self._cache:
            logs = self._own if k == self._day and self._own is not None else self._window.get(k, ())
            self._cache[k] = [(_t2s(log.punch_time), log) for log in logs]
        return self._cache[k]


def _production_manual_dates(employee_ids, lo: date_type, hi: date_type) -> dict:
    """{employee id: {dates of MANUAL override records}} over lo..hi: those days neither consume nor are closed by the
    night-session chain. One query for any number of employees."""
    out: dict = {}
    for emp_id, day in AttendanceDayRecord.objects.filter(
        employee_id__in=list(employee_ids), source="manual", date__gte=lo, date__lte=hi,
    ).values_list("employee_id", "date"):
        out.setdefault(emp_id, set()).add(day)
    return out


def _production_extend_history(windows: dict, first_day: date_type, floor: date_type, ruleset, manual_by_emp: dict) -> set:
    """Make every employee's punch window of `windows` ({employee id: {date: [AttendanceLog]}}, holding the punches from
    `floor` on) deep enough to resolve `first_day`: employees whose night-session walk has not met a sync point inside
    it get the punches back to first_day - MAX_CHAIN_DAYS from ONE query (all of them together). Returns the ids that
    were extended; nothing is read when nobody needs it."""
    needy = [
        emp_id
        for emp_id, window in windows.items()
        if psr.needs_history(
            _PunchWindow(window), first_day, floor, **psr.session_kwargs(ruleset, manual_by_emp.get(emp_id))
        )
    ]
    if not needy:
        return set()
    new_lo = first_day - timedelta(days=psr.MAX_CHAIN_DAYS)
    for log in AttendanceLog.objects.filter(
        employee_id__in=needy, date__gte=new_lo, date__lt=floor,
    ).order_by("punch_time"):
        windows[log.employee_id].setdefault(log.date, []).append(log)
    return set(needy)


def _production_session_logs(emp, d: date_type, own_logs, ruleset, prefetch) -> list:
    """The AttendanceLog objects of shift day `d` with night sessions resolved (production_shift_rules.resolve_day): a
    closing punch of the PREVIOUS night is dropped, and the next morning's closing punch of THIS night is added (it
    keeps its own date, so _chronological reads it as +24h). Needs the employee's punches from NIGHT_LOOKBACK_DAYS
    before `d` to the day after (one query, or prefetch["prod_logs_by_date"] / ["prod_logs_span"] from a bulk caller),
    one more query only when the chain runs back past that window without a sync point, and the dates of the
    employee's manual override days (prefetch["prod_manual_dates"], else one query)."""
    lo = d - timedelta(days=psr.NIGHT_LOOKBACK_DAYS)
    hi = d + timedelta(days=1)
    window = prefetch.get("prod_logs_by_date")
    span = prefetch.get("prod_logs_span")
    if window is None or span is None or span[0] > lo or span[1] < hi:
        window = {}
        for log in AttendanceLog.objects.filter(employee=emp, date__gte=lo, date__lte=hi).order_by("punch_time"):
            window.setdefault(log.date, []).append(log)
        floor = lo
    else:
        floor = span[0]
    manual = prefetch.get("prod_manual_dates")
    if manual is None:
        manual = _production_manual_dates([emp.pk], d - timedelta(days=psr.MAX_CHAIN_DAYS), hi).get(emp.pk, set())
    kwargs = psr.session_kwargs(ruleset, manual, emp.pk)
    by_date = _PunchWindow(window, d, own_logs)
    if psr.needs_history(by_date, d, floor, **kwargs):
        window = {k: list(v) for k, v in window.items()}  # the bulk caller's shared window is not touched
        _production_extend_history({emp.pk: window}, d, floor, ruleset, {emp.pk: manual})
        by_date = _PunchWindow(window, d, own_logs)
    return [log for _secs, log in psr.resolve_day(by_date, d, **kwargs)]


def _production_range_rules(prod_config, last_day: date_type):
    """The RuleSet for a whole range ending at `last_day`, or None when no day of it is judged by the new rules."""
    return psr.rules_for_day(prod_config, last_day)


def production_prefetch_for_day(employee_ids, d: date_type, prod_config=None) -> dict:
    """The production prefetch of a ROSTER day (many employees, one date). Hand `production_prefetch_for(pf, emp.id)`
    to every production employee's compute_day_record(prefetch=...): the night-session look-back of the whole roster
    is then a fixed number of queries (the punches, the manual override days, and one more for the employees whose
    night chain runs back past the default window) instead of some per employee. Nothing is loaded (and nothing
    queried beyond the config row) while the new rules do not judge `d`."""
    config = prod_config if prod_config is not None else ProductionShiftConfig.get()
    ruleset = psr.rules_for_day(config, d)
    pf = {"prod_ruleset": ruleset, "_by_employee": {}, "_manual": {}, "_floor": {}}
    if ruleset is None:
        return pf
    ids = list(employee_ids)
    lo = d - timedelta(days=psr.NIGHT_LOOKBACK_DAYS)
    hi = d + timedelta(days=1)
    pf["prod_logs_span"] = (lo, hi)
    by_employee: dict = pf["_by_employee"]
    for log in AttendanceLog.objects.filter(
        employee_id__in=ids, date__gte=lo, date__lte=hi,
    ).order_by("punch_time"):
        by_employee.setdefault(log.employee_id, {}).setdefault(log.date, []).append(log)
    pf["_manual"] = _production_manual_dates(ids, d - timedelta(days=psr.MAX_CHAIN_DAYS), hi)
    extended = _production_extend_history(by_employee, d, lo, ruleset, pf["_manual"])
    new_lo = d - timedelta(days=psr.MAX_CHAIN_DAYS)
    pf["_floor"] = {emp_id: new_lo for emp_id in extended}
    return pf


def production_prefetch_for(pf: dict, employee_id: int) -> dict:
    """One employee's slice of production_prefetch_for_day(), ready to merge into compute_day_record's `prefetch`."""
    out = {"prod_ruleset": pf["prod_ruleset"]}
    if pf["prod_ruleset"] is not None:
        out["prod_logs_by_date"] = pf["_by_employee"].get(employee_id, {})
        lo, hi = pf["prod_logs_span"]
        out["prod_logs_span"] = (pf["_floor"].get(employee_id, lo), hi)
        out["prod_manual_dates"] = pf["_manual"].get(employee_id, set())
    return out


def _existing_records_and_manual_days(emp, first_day: date_type, last_day: date_type, with_manual: bool):
    """(the employee's day records of first_day..last_day by date, the dates of their MANUAL records) in ONE query. With
    `with_manual` the query also returns the manual records of the MAX_CHAIN_DAYS before first_day and of the day after
    last_day, which the night-session chain needs (they neither consume nor are closed); otherwise the second value is
    None and the query is the plain one."""
    cond = Q(date__gte=first_day, date__lte=last_day)
    if with_manual:
        cond |= Q(
            source="manual",
            date__gte=first_day - timedelta(days=psr.MAX_CHAIN_DAYS),
            date__lte=last_day + timedelta(days=1),
        )
    rows = list(AttendanceDayRecord.objects.filter(cond, employee=emp))
    records = {r.date: r for r in rows if first_day <= r.date <= last_day}
    manual = {r.date for r in rows if r.source == "manual"} if with_manual else None
    return records, manual


def _production_bulk_prefetch(prefetch, emp, first_day, last_day, lookback, logs_by_date, ruleset, manual_dates):
    """Fill the production keys of a month / range prefetch: the punch window (`logs_by_date` already holds
    first_day - lookback .. last_day + 1), the manual days and, with ONE more query and only when the first day's night
    chain has no sync point inside the window, the punches back to first_day - MAX_CHAIN_DAYS."""
    floor = first_day - timedelta(days=lookback)
    if _production_extend_history({emp.pk: logs_by_date}, first_day, floor, ruleset, {emp.pk: manual_dates}):
        floor = first_day - timedelta(days=psr.MAX_CHAIN_DAYS)
    prefetch["prod_logs_by_date"] = logs_by_date
    prefetch["prod_logs_span"] = (floor, last_day + timedelta(days=1))
    prefetch["prod_manual_dates"] = manual_dates


def production_day_result(
    d: date_type, by_date, config=None, segments=None, ruleset=None, manual=None, employee_id=None
) -> dict:
    """The production result of day `d` from the employee's RAW punches, never writing anything (for reports and
    previews): `by_date` is {calendar date: [time | seconds, ...]} covering d - NIGHT_LOOKBACK_DAYS .. d + 1 (d -
    MAX_CHAIN_DAYS for a night chain that long: a shorter window treats its first day as a fresh start). `manual` =
    dates of the employee's manual override days (they neither consume nor are closed).

    Days on/after the effective date come from the shift table (with `rule_group` / `rule_note`); earlier days (or no
    usable table) from the legacy calculation on the day's own punches, the same function payroll runs. `config`,
    `segments` and `ruleset` may be passed to avoid loading them per call."""
    if config is None:
        config = ProductionShiftConfig.get()
    if ruleset is None:
        ruleset = psr.rules_for_day(config, d)
    elif not ruleset.applies(d):
        ruleset = None
    if ruleset is not None:
        # `employee_id`: a worker on a special shift that day is judged by it (production_shift_rules.select_group)
        result = psr.evaluate_with_session(ruleset, d, by_date, manual, employee_id)
        if result is not None:
            return result
    own = sorted(
        (t if not isinstance(t, int) else psr.s_to_time(t)) for t in by_date.get(d, [])
    )
    if ruleset is not None and own and not psr.resolve_day_times(
        by_date, d, **psr.session_kwargs(ruleset, manual, employee_id)
    ):
        # every punch of the day closed the night before (a 05:01 exit): the day has no work of its own, never "present"
        own = []
    return _compute_production(None, d, own, None, config, segments)


# ── Main entry: compute (or keep) the final record for one day ─────────────

def compute_day_record(emp, d: date_type, punch_logs=None, settings=None,
                       leave_dates=None, holiday_dates=None, half_day_leave_dates=None,
                       prod_config=None, prod_segments=None, prefetch=None, half_cl_dates=None):
    """
    Compute and persist the AttendanceDayRecord for (emp, d).
    Manual overrides are preserved -returns the existing row untouched.

    `half_cl_dates` ({date: {"first_half"|"second_half"}}, see _half_cl_dates_for_month) applies approved half-day
    Casual Leave (_apply_half_casual_leave). Like `half_day_leave_dates`, it is only applied when the caller supplies it
    (compute_month_records / compute_range_records always do).

    `prefetch`, when given, is a dict of data a bulk caller (compute_month_records)
    already fetched once for this employee's whole month instead of this
    function re-querying per day -this is what makes computing every
    employee's month (Report Log summary, payroll generation) fast instead
    of an O(employees × days) query storm. Recognized keys, all optional:
      assignments            -this employee's EmployeeShiftAssignment list
      existing_day_records    -{date: AttendanceDayRecord}
      manual_attendance_dates -set of date objects with a manual present row
      night_logs_by_date      -{date: [AttendanceLog, ...]} spanning one day
                                 before the month through the month's end,
                                 used by resolve_day_punch_logs' cross-midnight
                                 punch reattribution (see below)
      compensation_days_by_date -{date: [CompensationDayAnnouncement, ...]}
      compensation_ctx        -compensation_engine.CompContext: the OT /
                                 Compensation switches, the Type 1 rules and
                                 the relaxation HR granted, for the whole range
    Omitted (the default), every one of these is looked up fresh exactly as
    before -every other caller is unaffected.

    Compensation (staff only; master switch, the feature's own switch and its
    effective-from date all apply -see compensation_engine.py): a Type 1 OT
    allowance moves the first-punch limits later (from the claims date on:
    only once the HOD approved its claim), a company-announced late-in /
    early-out window replaces the shift's start / end and grace, a birthday is
    a paid full day with no detection before the claims date and, from it on,
    a normal day unless nobody punched (then paid birthday leave), and an OT
    relaxation / redeemed balance tops the day up to at most one shift. What
    shaped the day is recorded in compensation_kind / _minutes / _note.
    """
    prefetch = prefetch or {}
    assignments = prefetch.get("assignments")

    existing_day_records = prefetch.get("existing_day_records")
    if existing_day_records is not None:
        existing = existing_day_records.get(d)
    else:
        existing = AttendanceDayRecord.objects.filter(employee=emp, date=d).first()
    if existing and existing.source == "manual":
        return existing

    if settings is None:
        settings = PayrollSettings.get()

    if punch_logs is None:
        punch_logs = list(
            AttendanceLog.objects.filter(employee=emp, date=d).order_by("punch_time")
        )
    punch_times = sorted(p.punch_time for p in punch_logs)

    def _chronological(logs):
        # (seconds since THIS day's midnight, clock time), oldest first. A punch reattributed from
        # the next calendar date carries that date, so a 01:00 exit is 25:00 here -compared as a bare
        # clock time it would count as "before 13:30" (Morning half only) and as an early-out.
        return sorted((_t2s(p.punch_time) + 86400 * (p.date - d).days, p.punch_time) for p in logs)

    day_pairs = _chronological(punch_logs)

    # ── Cross-midnight punch reattribution ───────────────────────────────
    # An ordinary day's forgotten evening exit punch made hours late, after
    # midnight, would otherwise be misread as tomorrow's first punch -silently
    # shifting every one of tomorrow's real punches down a slot. See
    # resolve_day_punch_logs. No-ops (returns punch_logs unchanged) when
    # disabled in Settings or for non-staff employees.
    resolved_logs = resolve_day_punch_logs(
        emp, d, punch_logs, settings, assignments=assignments,
        logs_by_date=prefetch.get("night_logs_by_date"),
    )
    if resolved_logs is not punch_logs:
        punch_logs = resolved_logs
        day_pairs = _chronological(punch_logs)

    # Production, on/after the date the shift-table rules take over: the night session is resolved the same way (a
    # closing punch made the next morning belongs to the shift DAY the night began on). A day with no punches of its own
    # has nothing to resolve; an earlier day keeps its raw punches (legacy). `punch_times` stays the raw list.
    is_production = emp.employment_type == "production"
    prod_rules = None
    if is_production and punch_logs:
        if prod_config is None and "prod_ruleset" not in prefetch:
            prod_config = ProductionShiftConfig.get()  # read the settings row once for the rules AND the legacy fallback
        prod_rules = _production_rules_in_force(d, prod_config, prefetch)
        if prod_rules is not None:
            punch_logs = _production_session_logs(emp, d, punch_logs, prod_rules, prefetch)
            day_pairs = _chronological(punch_logs)
    day_secs = [s for s, _t in day_pairs]
    day_times = [t for _s, t in day_pairs]

    # Manual attendance entries (Attendance table) count as presence too
    manual_attendance_dates = prefetch.get("manual_attendance_dates")
    if manual_attendance_dates is not None:
        has_manual = d in manual_attendance_dates
    else:
        has_manual = Attendance.objects.filter(
            employee=emp, date=d.isoformat(), present=True
        ).exists()
    # A presence row next to real punches is the punch ingest's (it writes one for every punch), not HR marking the person
    # present. It only matters on a production day whose punches ALL belong to the night before (a 05:01 closing punch
    # resolved into the previous shift day): that day has no work of its own and must not become "present, 1 shift"
    # (owner 2026-11-18: the night-out punch was paid twice, e.g. Sunday 25 Oct for 1029).
    if has_manual and punch_times and not day_times:
        has_manual = False

    on_leave = (d in leave_dates) if leave_dates is not None else False
    is_holiday = (d in holiday_dates) if holiday_dates is not None else False
    # "morning" | "afternoon" | None -see _half_day_leave_dates_for_month.
    half_day_slot = half_day_leave_dates.get(d) if half_day_leave_dates is not None else None
    # Approved half-day Casual Leave of this date ({"first_half", "second_half"} or empty), staff only. Its half is not
    # expected at work, exactly like a Half-Day Leave's: `leave_slot` stands for either below wherever the arrival rules
    # must not charge the missing half (the Type 1 allowance, the arrival notes, the quarter-shift deduction).
    cl_portions = (half_cl_dates.get(d) or set()) if (half_cl_dates is not None and not is_production) else set()
    cl_slot = None
    if cl_portions:
        cl_slot = LeaveRequest.HALF_DAY_MORNING if "first_half" in cl_portions else LeaveRequest.HALF_DAY_AFTERNOON
    leave_slot = half_day_slot or cl_slot
    halves_attended = (False, False)  # (morning, evening) by the punches; set below for a staff day with punches

    fields = {
        "is_late": False, "is_half_shift": False, "early_leave": False,
        "late_afternoon": False,
        "morning_permission_excess": False, "evening_permission_excess": False,
        "morning_permission_applied": False, "evening_permission_applied": False,
        "middle_permission_today": False,
        "permission_afternoon": False, "permission_afternoon_with_request": False,
        "is_compensation_day": False,
        "is_half_day_leave": False,
        "arrival_zone": "",
        "late_reason": None,
        "first_punch": None, "last_punch": None,
        "compensation_kind": "", "compensation_minutes": 0, "compensation_note": "",
        "ot_extra_minutes": 0,
        "penalty_early_out": False, "penalty_deduction": Decimal("0.00"), "early_out_minutes": 0,
        "provisional_until": None,
    }

    # Every approved EmployeePermission of this day -each with its canonical
    # type and whether it is still within PayrollSettings.permission_monthly_
    # cap this calendar month. Staff only (Permission for production has no
    # equivalent role here). See _permissions_for_day; a bulk caller
    # (compute_month_records) supplies both prefetch keys once per month.
    day_perms: list = []
    has_permission = False
    permission_time = None
    if not is_production:
        day_perms = _permissions_for_day(
            emp, d, settings.permission_monthly_cap, prefetch=prefetch,
            shift_fn=lambda: _get_shift_for_date(emp, d, assignments=assignments),
        )
        # The untouched strict-mode lunch-return axis reads ANY approved
        # permission's time, regardless of type or cap status -unchanged
        # from before this rewrite.
        has_permission = bool(day_perms)
        permission_time = day_perms[0][0].permission_time if day_perms else None

    # The OT / Compensation context (switches, Type 1 rules, relaxation granted) and this day's announcements -staff
    # only; a master-off installation gets an empty context and no queries. A bulk caller supplies both once.
    comp_ctx = comp.CompContext()
    anns_today: list = []
    comp_day = None
    if not is_production:
        comp_ctx = prefetch.get("compensation_ctx")
        if comp_ctx is None:
            comp_ctx = comp.build_context(settings, d, d, employee_ids=[emp.pk])
        if comp_ctx.master:
            by_date = prefetch.get("compensation_days_by_date")
            if by_date is not None:
                anns_today = by_date.get(d, [])
            else:
                anns_today = list(CompensationDayAnnouncement.objects.filter(date=d).prefetch_related("employees"))
        # This day's legacy Compensation Day announcement (kind "day": the whole day is exempt from Late / Permission
        # detection), if any. A company-announced late-in / early-out window is NOT one: it only moves one edge (see
        # compensation_engine.window_times). See _compensation_day_for's docstring for scoping rules.
        comp_day = _compensation_day_for(
            emp, d, settings=settings, prefetched={d: anns_today}, kinds=("day",),
        )

    # Birthday Compensation placed on this date (2026-11-25, birthday_compensation.py: approved by the Department Head and
    # HR; CompContext.birthday_uses, no query). Its half (or both halves) is paid exactly like a half-day Casual Leave and
    # is not expected at work, so it joins the Casual Leave halves everywhere below (`paid_halves`).
    bday_use = None if is_production else comp.birthday_use_on(emp, d, comp_ctx)
    bday_halves = set(bday_use.halves) if bday_use is not None else set()
    paid_halves = cl_portions | bday_halves
    if bday_halves:
        cl_slot = LeaveRequest.HALF_DAY_MORNING if "first_half" in paid_halves else LeaveRequest.HALF_DAY_AFTERNOON
        leave_slot = half_day_slot or cl_slot

    ot_shift = None  # the REAL shift, for the day's OT measurement (set below when a staff day has punches)
    # The effective on-time limit of the day's morning arrival (seconds since midnight), exactly what the arrival timeline
    # below judged the first punch against: the shift's start + grace, moved by a company-announced late-in or a Type 1
    # allowance when one applied. Not stored: handed to a caller that wants to say HOW late (the Report Log's Daily Late
    # Report) on the returned record as `arrival_deadline_secs` (None when nothing was judged).
    arrival_deadline_secs = None
    marks: list = []  # [(kind, minutes, note)] compensation that shaped this day, most important first

    # Birthday (Compensation Leave C). OLD rule (a birthday before CompensationConfig.claims_from): a whole paid day
    # whatever the punches say -no Late / Early-Out / Permission / Half-Day detection. NEW rule (from claims_from on,
    # owner 2026-11-19): the day is judged normally from the punches; only a birthday with no punch at all (absent, or on
    # approved leave) becomes paid birthday leave, below, after the normal verdict. Manual overrides were returned
    # above, so they still win (an approved full-day Casual Leave is one).
    birthday_rule = None if is_production else comp.birthday_rule(emp, d, comp_ctx, assignments)
    birthday = birthday_rule == comp.BIRTHDAY_RULE_OLD
    if birthday:
        computed = {
            "status": AttendanceDayRecord.STATUS_PRESENT, "shifts_earned": Decimal("1.00"), "is_half_shift": False,
            "first_punch": day_times[0] if day_times else None,
            "last_punch": day_times[-1] if len(day_times) > 1 else None,
        }
        marks.append((
            comp.KIND_BIRTHDAY, 0,
            "Birthday: paid compensation leave for the whole day, so no late, early-out, permission or half-day "
            "detection applies",
        ))
    elif day_times or has_manual:
        if not day_times and has_manual:
            computed = {"status": "present", "shifts_earned": Decimal("1.00")}
        elif is_production:
            computed = None
            if prod_rules is not None:
                # a worker on a special shift that day is judged and paid by it (select_group)
                computed = psr.evaluate_day(prod_rules, d, day_secs, emp.pk)
                if computed is not None:
                    # rule_group / rule_note are for reports; they are not columns of the record
                    computed.pop("rule_group", None)
                    computed.pop("rule_note", None)
            if computed is None:
                # before the effective date (or no group fits this weekday): the legacy calculation, on the day's own
                # raw punches
                computed = _compute_production(
                    emp, d, punch_times if prod_rules is not None else day_times, settings, prod_config, prod_segments,
                )
        else:
            from .models import EmployeePermission

            shift = _get_shift_for_date(emp, d, assignments=assignments)
            ot_shift = shift
            # Company-announced late-in / early-out windows (Compensation Leave A): for this date the announced time
            # replaces the shift's own start / end AND grace, so the day is judged from it. Needs a shift to move, and
            # only ever relaxes it: a window stricter than this employee's own limit is ignored (_relaxing_windows).
            win_late, win_early = _relaxing_windows(
                shift, *(comp.window_times(emp, anns_today, comp_ctx) if shift is not None else (None, None))
            )
            shift_day = shift
            if win_late is not None:
                shift_day = _announced_start(shift_day, win_late)
            if win_early is not None:
                shift_day = _announced_end(shift_day, win_early)
            effective_shift, applied_morning, applied_evening = _effective_shift_for_day(shift_day, comp_day, day_perms)

            # Where the first punch falls with nothing compensating (the real shift), and with the announced window.
            first_s = day_secs[0]
            limits = arrival_limits_for(shift_day, settings)
            zone_real = zone_window = None
            if limits is not None:
                real_limits = arrival_limits_for(shift, settings)
                zone_real = arrival_zone_of(first_s, real_limits, permission_covers=applied_morning)
                zone_window = arrival_zone_of(first_s, limits, permission_covers=applied_morning)

            # Type 1: the next-day allowance (from the previous working day's extra work) shifts the limits later, but
            # only for an arrival that is still late after the window / an approved permission - an on-time or
            # permission-excused arrival leaves it unused - and only when it changes how the day is judged. A Half-Day
            # Leave for the MORNING expects no morning arrival, so there is nothing to cover; one for the afternoon
            # still owes a normal morning arrival (its Late verdict is kept below), so the allowance covers it.
            grant = None
            if (
                comp_ctx.allowance_possible and limits is not None and not comp_day
                and leave_slot != LeaveRequest.HALF_DAY_MORNING
                and zone_window not in (ZONE_ON_TIME, ZONE_EXCUSED)
            ):
                candidate = comp.allowance_for_arrival(emp, d, comp_ctx, settings, prefetch)
                if candidate is not None:
                    allowed_shift = _start_plus(shift_day, candidate.minutes)
                    allowed_limits = arrival_limits_for(allowed_shift, settings)
                    allowed_zone = arrival_zone_of(first_s, allowed_limits, permission_covers=applied_morning)
                    if comp_rules.zone_rank(allowed_zone) < comp_rules.zone_rank(zone_window):
                        grant = candidate
                        used = min(candidate.minutes, max(1, first_s // 60 - limits.on_time_until // 60))
                        plain_deadline = arrival_hhmm(limits.on_time_until)
                        shift_day = allowed_shift
                        limits = allowed_limits
                        effective_shift, applied_morning, applied_evening = _effective_shift_for_day(
                            shift_day, comp_day, day_perms)
                        if candidate.placed:
                            # OT claims v2 (2026-11-30): an allowance placed on this chosen day
                            covered = (
                                f"covered by the {candidate.minutes} min OT allowance earned on "
                                f"{candidate.source_date.strftime('%d %b')}, placed on this day"
                            )
                        else:
                            covered = (
                                f"covered by the {candidate.minutes} min late-in allowance earned from "
                                f"{comp_rules.describe_duration(candidate.extra)} of extra work on "
                                f"{candidate.source_date.strftime('%d %b')}"
                            )
                        marks.append((
                            comp.KIND_OT_ALLOWANCE, used,
                            f"OT allowance: first punch {arrival_hhmm(first_s)} is after the on-time limit "
                            f"{plain_deadline}; {covered}",
                        ))
            if (
                win_late is not None and not comp_day and zone_real is not None
                and comp_rules.zone_rank(zone_window) < comp_rules.zone_rank(zone_real)
            ):
                marks.insert(0, (
                    comp.KIND_WINDOW_LATE_IN, 0,
                    f"Company-announced late-in: staff may arrive until {win_late.strftime('%H:%M')} today (no grace), "
                    f"so the first punch {arrival_hhmm(first_s)} is judged from there",
                ))

            if limits is not None:
                arrival_deadline_secs = limits.on_time_until

            notes = _late_basis_notes(
                shift, comp_day, applied_morning, applied_evening,
                window_late=win_late, window_early=win_early, allowance_minutes=grant.minutes if grant else 0,
            )
            if settings.attendance_mode == "simple":
                computed = _compute_staff_simple(
                    emp, d, day_times, settings, effective_shift, notes=notes, punch_secs=day_secs
                )
            else:
                computed = _compute_staff_strict(
                    emp, d, punch_logs, day_times, assignments=assignments, settings=settings,
                    shift=effective_shift, has_permission=has_permission, permission_time=permission_time,
                    notes=notes,
                )
            # Which permissions did what today: an in-cap Morning Late-In / Evening Early-Out
            # shifted that edge ("applied"); one beyond the monthly cap did NOT ("excess") and the
            # edge was judged against the plain shift time; a Middle One-Hour never shifts anything.
            kinds = [(kind, in_cap) for _p, kind, in_cap in day_perms]
            morning_excess = (not applied_morning) and any(
                k == EmployeePermission.TYPE_MORNING_LATE_IN and not c for k, c in kinds)
            evening_excess = (not applied_evening) and any(
                k == EmployeePermission.TYPE_EVENING_EARLY_OUT and not c for k, c in kinds)
            computed["morning_permission_applied"] = applied_morning
            computed["evening_permission_applied"] = applied_evening
            computed["morning_permission_excess"] = morning_excess
            computed["evening_permission_excess"] = evening_excess
            computed["middle_permission_today"] = any(k == EmployeePermission.TYPE_MIDDLE_PERMISSION for k, _c in kinds)
            cap = max(0, int(settings.permission_monthly_cap or 0))
            excess_notes = []
            if morning_excess:
                excess_notes.append(
                    f"Morning Late-In permission approved but Excess (over {cap} per month): "
                    "judged against the plain shift start and counted as an excess permission")
            if evening_excess:
                excess_notes.append(
                    f"Evening Early-Out permission approved but Excess (over {cap} per month): "
                    "judged against the plain shift end and counted as an excess permission")
            if excess_notes:
                computed["late_reason"] = "; ".join(
                    [r for r in [computed.get("late_reason")] if r] + excess_notes)

            # Half-Day Detection -REPLACES whatever status/shifts_earned the
            # mode-specific function above would otherwise imply; identical
            # rule for both modes. A Compensation Day's leave_until_time, if
            # set, replaces the Evening Half cutoff for the day.
            second_half_override = comp_day.leave_until_time if (comp_day and comp_day.leave_until_time) else None
            if second_half_override is None and win_early is not None:
                # a company-announced early-out moves the Evening Half cut-off to its time, as leave_until_time does
                second_half_override = win_early
            # The morning arrival timeline: where the FIRST punch falls, measured from THIS shift's own start
            # and grace (arrival_rules.py) -or the announced late-in / the allowance-shifted start, worked out above.
            # An employee with no shift has no timeline (the fixed cut-off applies).
            status, shifts_earned, is_half = _half_day_status(
                day_secs, settings, second_half_start_override=second_half_override,
                first_half_limit_s=limits.first_half_until if limits else None,
            )
            # TODAY's unfinished day is judged by its punches so far, as before 2026-11-13: a morning punch alone is a
            # Half Day until a second-half punch arrives (owner 2026-11-26 - the released mobile app shows the server's
            # status; the newer screens show such a day as In progress via provisional_until, set below, and payroll
            # pays it 0, day_progress.py). The 13 Nov 'Present while still at work' step was removed.
            computed["status"] = status
            computed["shifts_earned"] = shifts_earned
            computed["is_half_shift"] = is_half
            if paid_halves:
                halves_attended = _halves_attended(
                    day_secs, settings, second_half_start_override=second_half_override,
                    first_half_limit_s=limits.first_half_until if limits else None,
                )

            arrival_note = zone = None  # the arrival timeline's note / zone, when it has one
            if limits is not None and day_secs:
                zone = arrival_zone_of(day_secs[0], limits, permission_covers=applied_morning)
                computed["arrival_zone"] = zone
                if zone != ZONE_LATE:
                    # Only an arrival inside the Late window (without a covering permission) is a Morning Late-In;
                    # the Late-In check above judged it against the plain / permission-shifted start, so wherever
                    # the timeline says otherwise (excused, quarter shift, second half) it is overruled here and
                    # the day is never charged twice.
                    computed["is_late"] = False
                    computed["late_reason"] = _reason_without(computed.get("late_reason"), "Morning Late-In")
                if zone in (ZONE_EXCUSED, ZONE_QUARTER, ZONE_SECOND_HALF) and not comp_day and not leave_slot:
                    note = arrival_note = explain_arrival(
                        zone, day_secs[0], limits, applied_morning, settings.arrival_quarter_deduction,
                        deducted=status == AttendanceDayRecord.STATUS_PRESENT,
                    )
                    computed["late_reason"] = "; ".join(
                        [n for n in (note, computed.get("late_reason")) if n]
                    )
                if (
                    zone == ZONE_QUARTER
                    and status == AttendanceDayRecord.STATUS_PRESENT
                    and not comp_day
                    and not leave_slot
                ):
                    # They came to work: a quarter shift comes off the day rather than a whole half. Only a day
                    # that is otherwise a Full Day is reduced - one already cut to a Half Day (no second-half
                    # punch) is not docked twice.
                    deduction = max(Decimal("0"), min(Decimal("1"), Decimal(str(settings.arrival_quarter_deduction))))
                    computed["shifts_earned"] = Decimal("1.00") - deduction

            # The evening edge. TODAY, while the shift is still running, a last punch is not yet the day's exit (a
            # lunch break, someone still at work): nothing is decided about leaving early until the shift's end plus
            # its grace has passed, and the day is stored as provisional so the background refresh works it out again
            # then (owner 2026-11-13: no Early-Out, and above all no Penalty Early Out deduction, for a lunch punch).
            evening_open = _evening_open_until(d, effective_shift)
            half_applied = False  # the early exit made the day a Half Day (below)
            if evening_open is not None:
                fields["provisional_until"] = evening_open
                if computed.get("early_leave"):
                    computed["early_leave"] = False
                    computed["late_reason"] = _reason_without(computed.get("late_reason"), "Evening Early-Out")
            elif len(day_secs) > 1 and not comp_day:
                # Penalty Early Out: leaving MORE than the penalty minutes before the day's effective end takes a part
                # of a shift off the day, separately from the late pool (the day is not also an Early-Out mark unless
                # Settings says so). Only a day that is otherwise Present: one already cut to a Half Day (no punch in
                # the second half) has lost its evening half and is not charged twice; a day with an approved half-day
                # leave / half-day CL may leave early by right. Measured from the end an approved permission or an
                # announced early-out moved. Works whatever the Evening Early-Out switch says.
                is_penalty, minutes_early, why = penalty_early_out_check(
                    day_secs[-1], effective_shift, settings, window_early=win_early, applied_evening=applied_evening,
                )
                # Early exit = Half Day (owner 2026-11-30): leaving before early_out_half_day_before (16:30) makes the
                # day a Half Day (0.50) INSTEAD of the Penalty Early Out above; a later early exit keeps the penalty.
                # The same days the penalty would judge (otherwise Present, no half-day leave / CL / compensation half),
                # charged once: the Half Day replaces any quarter-shift arrival deduction, and the day is an Early-Out
                # mark in the late pool only when the penalty's "also count in the late pool" switch says so.
                half_early, half_minutes, half_why = early_out_half_day_check(
                    day_secs[-1], effective_shift, settings, window_early=win_early, applied_evening=applied_evening,
                )
                # An approved UNPAID afternoon half-day leave (a Leave Request; no paid CL / Birthday Compensation half on
                # the day) is judged too (owner 2026-11-30): they worked the morning and the afternoon is the unpaid leave,
                # so leaving before the cut-off is a Half Day, not a paid Full Day. Leaving at / after it stays a Full Day
                # with no penalty (the leave covers the early exit). A morning half-day leave and paid halves are untouched.
                unpaid_afternoon_leave = half_day_slot == LeaveRequest.HALF_DAY_AFTERNOON and not paid_halves
                if (
                    half_early
                    and (not leave_slot or unpaid_afternoon_leave)
                    and computed.get("status") == AttendanceDayRecord.STATUS_PRESENT
                ):
                    computed["status"] = AttendanceDayRecord.STATUS_HALF
                    computed["shifts_earned"] = Decimal("0.50")
                    computed["is_half_shift"] = True
                    computed["early_leave"] = bool(getattr(settings, "early_out_penalty_in_late_pool", False))
                    if unpaid_afternoon_leave:
                        half_why = half_why.replace(
                            "instead of a Penalty Early Out", "; the afternoon is the approved half-day leave (unpaid)"
                        ).replace(" ;", ";")
                    elif computed["early_leave"]:
                        half_why += "; also counted as one Early-Out mark in the late pool"
                    computed["early_out_minutes"] = half_minutes
                    reason = _reason_without(computed.get("late_reason"), "Evening Early-Out")
                    if arrival_note and zone == ZONE_QUARTER and reason:
                        # the quarter-shift arrival is no longer deducted: the Half Day already took the whole evening
                        reason = reason.replace(arrival_note, explain_arrival(
                            zone, day_secs[0], limits, applied_morning, settings.arrival_quarter_deduction,
                            deducted=False, cost="the day is a Half Day for leaving early, so nothing further is deducted",
                        ))
                    computed["late_reason"] = "; ".join([r for r in [reason, half_why] if r])
                    is_penalty = False
                    half_applied = True
                if is_penalty and not leave_slot and computed.get("status") == AttendanceDayRecord.STATUS_PRESENT:
                    deduction = early_out_penalty_deduction(settings)
                    earned = Decimal(str(computed.get("shifts_earned") or 0))
                    taken = min(deduction, earned)
                    computed["shifts_earned"] = earned - taken
                    computed["penalty_early_out"] = True
                    computed["penalty_deduction"] = taken
                    computed["early_leave"] = bool(getattr(settings, "early_out_penalty_in_late_pool", False))
                    if computed["early_leave"]:
                        why += "; also counted as one Early-Out mark in the late pool"
                    computed["late_reason"] = "; ".join(
                        [r for r in [_reason_without(computed.get("late_reason"), "Evening Early-Out"), why] if r]
                    )
                if (computed.get("early_leave") or computed.get("penalty_early_out")) and not half_applied:
                    computed["early_out_minutes"] = minutes_early

            if (
                win_early is not None and not comp_day and settings.evening_early_out_enabled and len(day_times) > 1
                and evening_open is None and not computed.get("penalty_early_out") and not half_applied
            ):
                # An announced early-out was USED when the same exit would have been an Early-Out against the shift's
                # own end (with any approved permission) but is not one against the announced time.
                real_end_shift, _m, _e = _effective_shift_for_day(shift, comp_day, day_perms)
                would_be_early, _why = evening_early_out(day_times[-1], real_end_shift, punch_secs=day_secs[-1])
                if would_be_early and not computed.get("early_leave"):
                    marks.append((
                        comp.KIND_WINDOW_EARLY_OUT, 0,
                        f"Company-announced early-out: staff may leave from {win_early.strftime('%H:%M')} today "
                        f"(no grace), so leaving at {day_times[-1].strftime('%H:%M')} is not an early-out",
                    ))

        if comp_day:
            # Suppress every Late/Permission flag -a compensation day is
            # never penalized. Deliberately does NOT touch status/
            # shifts_earned/is_half_shift -Full vs Half still comes from
            # real punches (against leave_until_time as the effective shift
            # end, when set), never auto-granted.
            for key in (
                "early_leave", "late_afternoon",
                "permission_afternoon", "permission_afternoon_with_request",
            ):
                if key in computed:
                    computed[key] = False
            computed["is_late"] = False
            computed["late_reason"] = None

        # Half-Day Leave: a day the engine already resolved to Half Shift is
        # exactly what a half day covered by approved leave looks like -
        # don't invent a new status, just annotate it (shifts_earned stays
        # the same 0.50 Half Shift already pays, so payroll needs no
        # separate branch either). Deliberately does NOT touch a "present"/
        # "absent" outcome: if the employee worked the whole day anyway,
        # their real attendance wins (same "punches always win" rule the
        # on_leave check already follows); if they never punched at all,
        # that falls through to the ordinary absent branch below -a no-show
        # for the half they still owed is not covered by a half-day leave.
        if half_day_slot and not is_production and computed.get("status") == "half_shift":
            computed["is_half_day_leave"] = True
            if half_day_slot == LeaveRequest.HALF_DAY_MORNING:
                # Leave covers the morning -an afternoon-only arrival is
                # never "late"; they were never expected before the
                # half-shift reference time in the first place.
                computed["is_late"] = False
                computed["late_reason"] = _reason_without(computed.get("late_reason"), "Morning Late-In")
            else:
                # Afternoon slot: the employee still owes a normal morning
                # arrival, so whatever is_late the engine already computed for
                # that arrival is left exactly as it is -but the afternoon is
                # covered by the leave, so leaving at lunch is not an early-out.
                computed["early_leave"] = False
                computed["late_reason"] = _reason_without(computed.get("late_reason"), "Evening Early-Out")
    elif is_production:
        # Production employees have no leave/CL and work Sundays as a normal
        # day -only an explicit company Holiday exempts them; otherwise a
        # day with zero punches is simply Absent.
        if is_holiday:
            computed = {"status": "holiday", "shifts_earned": Decimal("0")}
        else:
            computed = {"status": "absent", "shifts_earned": Decimal("0")}
    elif on_leave:
        computed = {"status": "on_leave", "shifts_earned": Decimal("0")}
    elif is_holiday or _sunday(d):
        computed = {"status": "holiday", "shifts_earned": Decimal("0")}
    else:
        computed = {"status": "absent", "shifts_earned": Decimal("0")}

    # Birthday, NEW rule: a birthday nobody punched on (absent, or approved full / half-day leave or half-day Casual
    # Leave without a punch) is a PAID birthday leave: present, one full shift, marker "birthday", and the half-day CL
    # step below is skipped so the day is paid once as the birthday (the Casual Leave balance itself is counted from the
    # CasualLeaveRequest rows, see cl_balance). A worked birthday (any punch) stays the normal day computed above.
    # Only a birthday that is OVER (before today, IST) can be "not worked": TODAY's birthday with no punch yet is judged
    # normally and stored as provisional until midnight, so the background refresh (attendance_refresh.
    # refresh_provisional) works it out again the next day, when it becomes paid birthday leave if nobody punched.
    birthday_leave = False
    if (
        birthday_rule == comp.BIRTHDAY_RULE_NEW
        and not day_times
        and not has_manual
        and computed.get("status") in (AttendanceDayRecord.STATUS_ABSENT, "on_leave")
        and d >= ist_today()
    ):
        from .clock import FACTORY_TZ

        fields["provisional_until"] = datetime.combine(d + timedelta(days=1), datetime.min.time()).replace(
            tzinfo=FACTORY_TZ
        )
    elif (
        birthday_rule == comp.BIRTHDAY_RULE_NEW
        and not day_times
        and not has_manual
        and computed.get("status") in (AttendanceDayRecord.STATUS_ABSENT, "on_leave")
        # a birthday already turned into an APPROVED credit (it was worked, then its punches were corrected away) is
        # never ALSO a paid birthday leave: one benefit per birthday (security review 2026-11-19)
        and not _approved_birthday_credit(emp.pk, d)
    ):
        why = "approved leave on the birthday" if computed.get("status") == "on_leave" else "no punch on the birthday"
        computed = {
            "status": AttendanceDayRecord.STATUS_PRESENT, "shifts_earned": Decimal("1.00"), "is_half_shift": False,
        }
        marks.append((
            comp.KIND_BIRTHDAY, 0,
            f"Birthday leave: a paid day off for the birthday ({why}); no leave or Casual Leave balance is used",
        ))
        birthday_leave = True

    if paid_halves and not (birthday or birthday_leave):
        paid = _apply_half_casual_leave(computed, paid_halves, halves_attended)
        if paid and bday_halves:
            marks.append((comp.KIND_BIRTHDAY_COMP, 0, _birthday_comp_note(bday_halves, bday_use.birthdays)))

    if not is_production:
        # OT measurement (a plain fact, whatever the switches say): minutes the last punch is past the REAL shift end.
        if ot_shift is not None and len(day_secs) > 1:
            fields["ot_extra_minutes"] = comp.ot_extra_for_day(day_secs, ot_shift, comp.is_off_day(emp, d, assignments))
        # An OT relaxation HR assigned / a balance HR redeemed for this date tops the day up to at most one shift.
        entries = comp.relaxation_entries(emp, d, comp_ctx)
        if (
            entries
            and computed.get("status") in ("present", "half_shift", "absent", "on_leave")
            and not comp.is_off_day(emp, d, assignments)
        ):
            total, added = comp.relaxation_topup(Decimal(str(computed.get("shifts_earned") or 0)), entries)
            if added > 0:
                computed["status"], computed["is_half_shift"] = comp.status_for_total(total)
                computed["shifts_earned"] = total
                sources = ", ".join(dict.fromkeys(label for _s, label in entries))
                marks.append((comp.KIND_RELAXATION, 0, f"Compensation relaxation: {added:.2f} shift added from {sources}"))
        if marks:
            order = [
                comp.KIND_BIRTHDAY, comp.KIND_BIRTHDAY_COMP, comp.KIND_RELAXATION, comp.KIND_WINDOW_LATE_IN,
                comp.KIND_WINDOW_EARLY_OUT, comp.KIND_OT_ALLOWANCE,
            ]
            marks.sort(key=lambda m: order.index(m[0]))
            fields["compensation_kind"] = marks[0][0]
            fields["compensation_minutes"] = next((m[1] for m in marks if m[0] == comp.KIND_OT_ALLOWANCE), 0)
            fields["compensation_note"] = "; ".join(m[2] for m in marks)

    fields.update(computed)
    fields["is_compensation_day"] = bool(comp_day)

    fields["total_punches"] = len(punch_times)
    fields["computed_mode"] = (
        "production" if emp.employment_type == "production" else settings.attendance_mode
    )
    fields["source"] = "auto"
    _primary_raw = _resolve_primary_source(punch_logs, has_manual=has_manual)
    if _primary_raw:
        from .geo_attendance_views import source_label
        fields["primary_source"] = source_label(_primary_raw)
    else:
        fields["primary_source"] = None
    # Normalize to the field's actual DB precision (2 decimal places) so a
    # freshly computed value (e.g. the literal Decimal("0")) compares equal
    # in *representation*, not just value, to one read back from the DB —
    # otherwise the skip-write check below would never fire for zero-shift
    # days, since Decimal("0") == Decimal("0.00") but str() differs.
    fields["shifts_earned"] = Decimal(fields["shifts_earned"]).quantize(Decimal("0.01"))

    # Skip the write entirely when the freshly computed values match what's
    # already persisted -a day's outcome rarely changes once computed, and
    # this turns the common "nothing changed since last time" case (bulk
    # month-wide reads) into zero write queries instead of one per day.
    if existing is not None and all(getattr(existing, k) == v for k, v in fields.items()):
        existing.arrival_deadline_secs = arrival_deadline_secs
        return existing

    record, _ = AttendanceDayRecord.objects.update_or_create(
        employee=emp, date=d, defaults=fields,
    )
    record.arrival_deadline_secs = arrival_deadline_secs
    return record


def compensation_prefetch_for_day(settings, d: date_type, employee_ids) -> dict:
    """The compensation prefetch keys for a ROSTER day (many employees, one date): hand them to every employee's
    compute_day_record(prefetch=...), so the roster costs a fixed handful of queries instead of a few per employee.
    With the Type 1 allowance on, the previous working day's facts of the whole roster are loaded together (three
    queries) the first time a late arrival needs them, instead of a few queries per late arrival."""
    ids = list(employee_ids)
    ctx = comp.build_context(settings, d, d, employee_ids=ids)
    if ctx.allowance_on:
        ctx.roster = comp.RosterLookback(ids, d)
    return {
        "compensation_ctx": ctx,
        "compensation_days_by_date": _compensation_days_by_date(d, d, settings),
    }


def compensation_prefetch_for_range(settings, date_from: date_type, date_to: date_type) -> dict:
    """The employee-independent compensation facts of [date_from, date_to] (the switches, the Type 1 rules, the relaxation
    granted to anybody, the announcements), built ONCE. A loop over many employees passes it as `comp_prefetch` to every
    compute_month_records / compute_range_records call, so each employee costs only their own look-back instead of
    re-reading the company-wide facts. The range must cover every employee's range in the loop."""
    return {
        "compensation_ctx": comp.build_context(settings, date_from, date_to),
        "compensation_days_by_date": _compensation_days_by_date(date_from, date_to, settings),
    }


def compute_month_records(emp, year: int, month: int, settings=None, comp_prefetch=None):
    """
    Compute final records for every elapsed day of the month. Returns list.

    Everything compute_day_record() would otherwise look up one day at a
    time (existing AttendanceDayRecord, manual Attendance rows, the
    employee's shift assignment(s)) is fetched here ONCE for the whole month
    and handed down via `prefetch`.
    Calling this per employee across a full roster (Report Log summary,
    Payroll generation) would otherwise be an O(employees × days) query
    storm -this keeps each employee's month to a small, fixed number of
    queries regardless of how many days are in it.

    `comp_prefetch`, when given, is compensation_prefetch_for_range() built once by a loop over many employees: the
    company-wide compensation facts are then not re-read for every employee.
    """
    if settings is None:
        settings = PayrollSettings.get()

    days_in_month = calendar.monthrange(year, month)[1]
    today = ist_today()
    month_start = date_type(year, month, 1)
    month_end = date_type(year, month, days_in_month)

    # The OT / Compensation context for the whole month, built ONCE (a fixed handful of queries whatever the number of
    # days): the switches, the Type 1 rules, the relaxation granted. Production employees have none. When the Type 1
    # allowance is on, the first days of the month need the previous working day's OT, which can lie up to
    # LOOKBACK_DAYS back (a Sunday and a festival in between), so the punches / shift assignments reach back that far.
    comp_days_by_date = None
    if emp.employment_type == "production":
        comp_ctx = comp.CompContext()
    elif comp_prefetch is not None:
        comp_ctx = comp.with_lookback(comp_prefetch["compensation_ctx"], emp, month_start)
        comp_days_by_date = comp_prefetch["compensation_days_by_date"]
    else:
        comp_ctx = comp.build_context(settings, month_start, month_end, employee_ids=[emp.pk], lookback_employee=emp)
    lookback = comp_rules.LOOKBACK_DAYS if comp_ctx.allowance_on else 1

    # Production: the shift-table rules judge the month's days from the effective date on (None = every day legacy).
    # They resolve night sessions, which needs the punches of the days before the month too.
    prod_config = ProductionShiftConfig.get() if emp.employment_type == "production" else None
    prod_rules = _production_range_rules(prod_config, month_end) if prod_config is not None else None
    if prod_rules is not None:
        lookback = max(lookback, psr.NIGHT_LOOKBACK_DAYS)

    # One day before AND after the month too -cross-midnight punch
    # reattribution (resolve_day_punch_logs) for the LAST day of the month
    # needs the following day's early punches to check, and for symmetry the
    # first day of the month also gets the previous day's punches available.
    logs = AttendanceLog.objects.filter(
        employee=emp, date__gte=month_start - timedelta(days=lookback), date__lte=month_end + timedelta(days=1),
    ).order_by("punch_time")
    logs_by_date = {}
    for log in logs:
        logs_by_date.setdefault(log.date, []).append(log)

    leave_dates = _leave_dates_for_month(emp, year, month)
    holiday_dates = _holiday_dates_for_month(year, month)
    half_day_leave_dates = _half_day_leave_dates_for_month(emp, year, month)
    half_cl_dates = _half_cl_dates_for_month(emp, year, month)

    prod_segments = (
        list(ProductionShiftSegment.objects.filter(is_active=True))
        if emp.employment_type == "production" else None
    )

    from .models import EmployeeShiftAssignment

    assignments = list(
        EmployeeShiftAssignment.objects.filter(employee=emp, effective_from__lte=month_end)
        .filter(Q(effective_to__isnull=True) | Q(effective_to__gte=month_start - timedelta(days=lookback)))
        .select_related("shift")
    )
    existing_day_records, prod_manual_dates = _existing_records_and_manual_days(
        emp, month_start, month_end, with_manual=prod_rules is not None,
    )
    manual_attendance_dates = {
        date_type.fromisoformat(str(dt)[:10])
        for dt in Attendance.objects.filter(
            employee=emp, date__gte=month_start.isoformat(), date__lte=month_end.isoformat(),
            present=True,
        ).values_list("date", flat=True)
    }
    from .models import EmployeePermission
    approved_permissions_by_date = {}
    approved_permissions_this_month = {(year, month): []}
    if emp.employment_type != "production":
        for p in EmployeePermission.objects.filter(
            employee=emp, date__gte=month_start, date__lte=month_end, status="approved",
        ).order_by("updated_at"):
            # EVERY approved row of a date is kept (an employee can hold a Morning Late-In AND an
            # Evening Early-Out the same day), and the cap-position list needs every row too
            # (list order doesn't matter -_permissions_for_day only filters/counts it).
            approved_permissions_by_date.setdefault(p.date, []).append(p)
            approved_permissions_this_month[(year, month)].append((p.date, p.id))
    prefetch = {
        "assignments": assignments,
        "existing_day_records": existing_day_records,
        "manual_attendance_dates": manual_attendance_dates,
        "night_logs_by_date": logs_by_date,
        "approved_permissions_by_date": approved_permissions_by_date,
        "approved_permissions_this_month": approved_permissions_this_month,
        "compensation_days_by_date": (
            None if emp.employment_type == "production"
            else comp_days_by_date if comp_days_by_date is not None
            else _compensation_days_by_date(month_start, month_end, settings)
        ),
        "compensation_ctx": comp_ctx,
    }
    if prod_config is not None:
        prefetch["prod_ruleset"] = prod_rules
        if prod_rules is not None:
            _production_bulk_prefetch(prefetch, emp, month_start, month_end, lookback, logs_by_date, prod_rules, prod_manual_dates)

    records = []
    for day in range(1, days_in_month + 1):
        d = date_type(year, month, day)
        if d > today:
            break
        rec = compute_day_record(
            emp, d,
            punch_logs=logs_by_date.get(d, []),
            settings=settings,
            leave_dates=leave_dates,
            holiday_dates=holiday_dates,
            half_day_leave_dates=half_day_leave_dates,
            prod_config=prod_config,
            prod_segments=prod_segments,
            prefetch=prefetch,
            half_cl_dates=half_cl_dates,
        )
        records.append(rec)
        # The days after this one read it back (the Type 1 allowance needs the previous working day's FRESH OT).
        existing_day_records[d] = rec
    return records


def compute_range_records(emp, date_from: date_type, date_to: date_type, settings=None, comp_prefetch=None):
    """
    Compute final records for every day in [date_from, date_to] (inclusive).

    Builds the same full prefetch dict compute_month_records does (shift
    assignments, existing AttendanceDayRecord rows, manual attendance,
    approved permissions -see that function's docstring), just scoped to an
    arbitrary range instead of a calendar month. This used to only prefetch
    night_logs_by_date, leaving compute_day_record to fall back to a live
    query per missing key on EVERY day -harmless for a single employee's
    range (attendance_search/range's own use), but attendance_report_log_sheet
    calls this once per employee across the whole roster, which turned that
    per-day gap into exactly the O(employees × days) query storm
    compute_month_records's docstring warns about avoiding.

    `comp_prefetch`: see compute_month_records.
    """
    if settings is None:
        settings = PayrollSettings.get()

    today = ist_today()
    # The OT / Compensation context for the range, built once (see compute_month_records).
    comp_days_by_date = None
    if emp.employment_type == "production":
        comp_ctx = comp.CompContext()
    elif comp_prefetch is not None:
        comp_ctx = comp.with_lookback(comp_prefetch["compensation_ctx"], emp, date_from)
        comp_days_by_date = comp_prefetch["compensation_days_by_date"]
    else:
        comp_ctx = comp.build_context(settings, date_from, date_to, employee_ids=[emp.pk], lookback_employee=emp)
    lookback = comp_rules.LOOKBACK_DAYS if comp_ctx.allowance_on else 1
    # Production: see compute_month_records (shift-table rules + the night-session look-back).
    prod_config = ProductionShiftConfig.get() if emp.employment_type == "production" else None
    prod_rules = _production_range_rules(prod_config, date_to) if prod_config is not None else None
    if prod_rules is not None:
        lookback = max(lookback, psr.NIGHT_LOOKBACK_DAYS)
    # One day of padding on each side -cross-midnight punch reattribution
    # (resolve_day_punch_logs) for the last day needs the following day's
    # early punches to check.
    logs = AttendanceLog.objects.filter(
        employee=emp, date__gte=date_from - timedelta(days=lookback), date__lte=date_to + timedelta(days=1),
    ).order_by("punch_time")
    logs_by_date = {}
    for log in logs:
        logs_by_date.setdefault(log.date, []).append(log)

    # EVERY calendar month the range touches -not just the two it starts and ends in: a range over
    # three or more months (attendance search allows ~100 days) used to skip the middle month, whose
    # permissions then had no cap-position list and were all treated as in-cap.
    months = set()
    _cursor = date_from.replace(day=1)
    while _cursor <= date_to:
        months.add((_cursor.year, _cursor.month))
        _cursor = (_cursor.replace(day=28) + timedelta(days=4)).replace(day=1)
    leave_dates, holiday_dates = set(), set()
    half_day_leave_dates: dict = {}
    half_cl_dates: dict = {}
    for y, m in months:
        leave_dates |= _leave_dates_for_month(emp, y, m)
        holiday_dates |= _holiday_dates_for_month(y, m)
        half_day_leave_dates.update(_half_day_leave_dates_for_month(emp, y, m))
        half_cl_dates.update(_half_cl_dates_for_month(emp, y, m))

    prod_segments = (
        list(ProductionShiftSegment.objects.filter(is_active=True))
        if emp.employment_type == "production" else None
    )

    from .models import EmployeePermission, EmployeeShiftAssignment

    assignments = list(
        EmployeeShiftAssignment.objects.filter(employee=emp, effective_from__lte=date_to)
        .filter(Q(effective_to__isnull=True) | Q(effective_to__gte=date_from - timedelta(days=lookback)))
        .select_related("shift")
    )
    existing_day_records, prod_manual_dates = _existing_records_and_manual_days(
        emp, date_from, date_to, with_manual=prod_rules is not None,
    )
    manual_attendance_dates = {
        date_type.fromisoformat(str(dt)[:10])
        for dt in Attendance.objects.filter(
            employee=emp, date__gte=date_from.isoformat(), date__lte=date_to.isoformat(),
            present=True,
        ).values_list("date", flat=True)
    }
    approved_permissions_by_date = {}
    if emp.employment_type != "production":
        for p in EmployeePermission.objects.filter(
            employee=emp, date__gte=date_from, date__lte=date_to, status="approved",
        ).order_by("updated_at"):
            approved_permissions_by_date.setdefault(p.date, []).append(p)

    # Cap position must always be judged against the FULL calendar month(s)
    # touched, never just whatever (possibly partial-month) range was
    # requested -queried separately per month, same `months` set already
    # built above for leave/holiday dates.
    approved_permissions_this_month: dict = {}
    if emp.employment_type != "production":
        for y, m in months:
            m_start = date_type(y, m, 1)
            m_end = date_type(y, m, calendar.monthrange(y, m)[1])
            approved_permissions_this_month[(y, m)] = list(
                EmployeePermission.objects.filter(
                    employee=emp, date__gte=m_start, date__lte=m_end, status="approved",
                ).values_list("date", "id")
            )

    prefetch = {
        "assignments": assignments,
        "existing_day_records": existing_day_records,
        "manual_attendance_dates": manual_attendance_dates,
        "night_logs_by_date": logs_by_date,
        "approved_permissions_by_date": approved_permissions_by_date,
        "approved_permissions_this_month": approved_permissions_this_month,
        "compensation_days_by_date": (
            None if emp.employment_type == "production"
            else comp_days_by_date if comp_days_by_date is not None
            else _compensation_days_by_date(date_from, date_to, settings)
        ),
        "compensation_ctx": comp_ctx,
    }
    if prod_config is not None:
        prefetch["prod_ruleset"] = prod_rules
        if prod_rules is not None:
            _production_bulk_prefetch(prefetch, emp, date_from, date_to, lookback, logs_by_date, prod_rules, prod_manual_dates)

    records = []
    d = date_from
    while d <= date_to:
        if d > today:
            break
        rec = compute_day_record(
            emp, d,
            punch_logs=logs_by_date.get(d, []),
            settings=settings,
            leave_dates=leave_dates,
            holiday_dates=holiday_dates,
            half_day_leave_dates=half_day_leave_dates,
            prod_config=prod_config,
            prod_segments=prod_segments,
            prefetch=prefetch,
            half_cl_dates=half_cl_dates,
        )
        records.append(rec)
        existing_day_records[d] = rec
        d += timedelta(days=1)
    return records


def month_summary_from_records(records) -> dict:
    """Aggregate totals used by the weekly search table and payroll. A day still in progress (TODAY while its shift is
    running, day_progress.is_in_progress) is left out of every count until it is final; totalDays / workingDays still
    count it, and inProgressDays says how many there were."""
    from .day_progress import is_in_progress

    all_records = list(records)
    records = [r for r in all_records if not is_in_progress(getattr(r, "provisional_until", None))]
    present = sum(1 for r in records if r.status == "present")
    half = sum(1 for r in records if r.status == "half_shift" or r.is_half_shift)
    absent = sum(1 for r in records if r.status == "absent")
    leave = sum(1 for r in records if r.status == "on_leave")
    holidays = sum(1 for r in records if r.status == "holiday")
    late = sum(1 for r in records if r.is_late)
    shifts = sum((r.shifts_earned or Decimal("0")) for r in records)
    working_days = len(all_records) - holidays
    return {
        "totalDays": len(all_records),
        "workingDays": working_days,
        "present": present,
        "halfShift": half,
        "absent": absent,
        "onLeave": leave,
        "holidays": holidays,
        "late": late,
        "totalShifts": str(shifts),
        # Effective attendance = full presents + 0.5 × halves
        "effectiveDays": str(Decimal(present) + Decimal(half) * Decimal("0.5")),
        "inProgressDays": len(all_records) - len(records),
    }
