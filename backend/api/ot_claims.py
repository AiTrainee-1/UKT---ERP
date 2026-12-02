"""
OT compensation claims v2 (owner brief 2026-11-30): a Type 1 late-in allowance and a Type 2 OT shift value are placed on a
CHOSEN date. The endpoints are in ot_claims_views.py; the full contract is in api-database-reference.md ("Compensation -
OT claims on a chosen date (2026-11-30)").

From CompensationConfig.ot_claims_from (1 Oct 2026 since migration 0210; before it the default was 1 Nov 2026):
  * no automatic Type 1 allowance applies to any ARRIVAL (compensation_engine.allowance_for_arrival). An allowance is a
    balance item the employee places on a day of their choice (their Department Head approves it: workflow holiday_work,
    the head alone) or HR assigns (applies at once). On that day it moves the on-time limit by its minutes, exactly like the
    old next-day grant; an arrival beyond start + grace + allowance stays Late. A placed allowance the day does not need
    (on time anyway, or too late) is still used: the date was chosen.
  * a Type 2 OT record's shift value (compensation_claims.ot_credit) is placed WHOLE on one chosen day: the claim goes to
    the Department Head, then HR (hr_step: workflow compensation_placement), WHOEVER raises it (owner 2026-12-02: HR's
    "assign" is a submission like the employee's own claim, never applied at once, and HR raising it is never the HR
    approval; an employee without a Department Head who may approve it is refused, code no_hod). The final approval writes
    the credit, a debit of the same value dated the chosen day and relaxes that day (the placed credit of 2026-11-28).
    HR's assignment of a Type 1 allowance still applies at once.

A claim is a HolidayWorkClaim (no new table):
  Type 1  kind ot_allowance, overtime_record, work_date = the OT date, minutes, shifts 0, use_date = the chosen day,
          hr_step False
  Type 2  kind ot_shift, overtime_record, work_date = the OT date, shifts = use_shifts = the value, use_date, hr_step True

What is available (items): Type 1 = every allowance record dated on/after the cut, plus the records of the LOOKBACK_DAYS
before it whose next working day is on/after it (the automatic application to that day is undone: "given back"); Type 2 =
every shift record dated on/after the cut that HR has not decided. One open claim per record and at most one open Type 1
allowance per day (both enforced by the database too), a Type 2 value placed whole. A rejected claim frees its record.
An item does not lapse: only the day it is placed on must lie in the placement window.

The days a claim may be placed on (allowance_days / shift_days): the placement window (45 days back, 90 ahead), never a
Payroll Done month, before joining, a Sunday / declared holiday / off Saturday, or before the cut. Type 1: a day that has
come (today once punched) only when it is stored Late and its late minutes fit the allowance; a day still to come (today
before the first punch) always. Type 2: compensation_placement.day_options, only days that take the WHOLE value.

Sunday / holiday work as Type 2 items (owner brief 2026-12-02, off_day_work.py): a worked Sunday / declared holiday / off
Saturday from 1 Oct 2026 is an OvertimeRecord of ot_type "off_day" (hidden from OvertimeRecord.objects) listed in the
`shift` block with source "overtime:<id>", valued by the engine (suggested_shifts: the day's shifts in quarters, at most
1.00) and placed WHOLE on a day of its earned month like a Type 2 value (rule kind holidayWork). Its claim is a
holiday_work claim (create_off_day_claim: overtime_record = the row, use_date / use_shifts = the value, hr_step: the
Department Head, then HR, also when HR raises or "assigns" it), so the reports, the payroll calendar and both apps'
approval screens keep calling it Sunday / holiday compensation. An available item's statusLabel names the day ("Sunday
work", "Holiday work: Diwali", "Off Saturday work"); every other state keeps its usual words.
"""

from __future__ import annotations

import datetime as dt
import logging
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal

from django.db import IntegrityError, transaction
from django.utils import timezone

from . import approval_workflow as approval
from . import comp_window as win
from . import compensation_rules as rules
from . import off_day_work as off_days
from .clock import ist_today
from .compensation_shared import date_text, full_name, holiday_names, parse_join_date, shifts_text
from .models import CompensationConfig, Employee, HolidayWorkClaim, OvertimeRecord

logger = logging.getLogger(__name__)

SOURCE_ALLOWANCE = "allowance"
SOURCE_OVERTIME = "overtime"
SOURCES = (SOURCE_ALLOWANCE, SOURCE_OVERTIME)
TYPE_ALLOWANCE = "allowance"
TYPE_SHIFT = "shift"

# the employee's history: the last HISTORY_DAYS days, plus every item still available
HISTORY_DAYS = 90
ZERO = Decimal("0.00")
MAX_REASON_LENGTH = 500
T1_WORKFLOW = "holiday_work"  # the Department Head alone
T2_WORKFLOW = "compensation_placement"  # the Department Head, then HR
OPEN = HolidayWorkClaim.OPEN_STATUSES

# item statuses
AVAILABLE = "available"
PENDING = "pending"  # Type 1: waits for the Department Head
PENDING_HOD = "pending_hod"  # Type 2: waits for the Department Head
PENDING_HR = "pending_hr"  # Type 2: the head approved, waits for HR
USED = "used"  # Type 1: approved (placed on useDate, or a legacy claim on the next working day)
PLACED = "placed"  # Type 2: approved on useDate
AUTO = "auto"  # Type 1 before the cut: the old automatic rule (history only)
CREDITED = "credited"  # Type 2: an older plain credit claim approved (added to the balance, no date)
PAID = "paid"  # Type 2: HR paid it the old way
ASSIGNED = "assigned"  # Type 2: HR assigned it the old way (relaxation)
NOT_COMPENSATED = "not_compensated"  # HR rejected the overtime
EXPIRED = "expired"  # not requested by the end of its claim window (comp_window.py, owner 2026-12-01)


def _claims():
    from . import compensation_claims

    return compensation_claims


def _error(code: str, message: str, status: int = 400):
    return _claims().ClaimError(code, message, status)


def short_day(d: dt.date | None) -> str:
    """'Wed 3 Dec'."""
    return f"{d.strftime('%a')} {d.day} {d.strftime('%b')}" if d else ""


def cut(cfg: CompensationConfig) -> dt.date:
    """The first day of the chosen-date rules (CompensationConfig.ot_claims_from)."""
    return cfg.ot_claims_from or dt.date(1970, 1, 1)


def _hhmm(t) -> str | None:
    return t.strftime("%H:%M") if t else None


# ─────────────────────────── which records follow these rules ───────────────────────────


def is_v2_allowance(record: OvertimeRecord, cfg: CompensationConfig, assignments=None) -> bool:
    """A Type 1 record placed on a chosen date: dated on/after the cut, or dated in the LOOKBACK_DAYS before it with its
    next working day on/after it (its automatic application there is undone: the allowance is given back)."""
    if record.ot_type != OvertimeRecord.OT_TYPE_ALLOWANCE:
        return False
    start = cut(cfg)
    if record.date >= start:
        return True
    if record.date < start - timedelta(days=rules.LOOKBACK_DAYS):
        return False
    from .overtime import next_working_day

    following = next_working_day(record.employee, record.date, assignments)
    return following is not None and following >= start


def is_v2_shift(record: OvertimeRecord, cfg: CompensationConfig) -> bool:
    """A Type 2 record whose value is placed on a chosen date: dated on/after the cut."""
    return record.ot_type == OvertimeRecord.OT_TYPE_SHIFT and record.date >= cut(cfg)


def is_v2_record(record: OvertimeRecord, cfg: CompensationConfig, assignments=None) -> bool:
    return is_v2_shift(record, cfg) or is_v2_allowance(record, cfg, assignments)


def shift_value(record: OvertimeRecord) -> Decimal:
    """The Type 2 value placed whole: the record's detected shift value (compensation_claims.ot_credit)."""
    return _claims().ot_credit(record)


def parse_source(raw) -> tuple[str, int]:
    """'allowance:12' | 'overtime:5' (or {type, id}) -> (type, record id); raises ClaimError(invalid)."""
    if isinstance(raw, dict):
        kind, value = raw.get("type"), raw.get("id")
    elif isinstance(raw, str):
        kind, _, value = raw.partition(":")
    else:
        kind, value = None, None
    if kind not in SOURCES:
        raise _error("invalid", "source must be allowance:<record id> or overtime:<record id>.")
    try:
        record_id = int(value)
    except (TypeError, ValueError):
        raise _error("invalid", f"source must name the overtime record: {kind}:<record id>.") from None
    if record_id <= 0:
        raise _error("invalid", f"source must name the overtime record: {kind}:<record id>.")
    return kind, record_id


def claim_kind(source_type: str) -> str:
    return HolidayWorkClaim.KIND_OT_ALLOWANCE if source_type == SOURCE_ALLOWANCE else HolidayWorkClaim.KIND_OT_SHIFT


def rule_kind(source_type_or_ot_type: str) -> str:
    """The expiry rule kind (comp_window) of a source / an OT record type: otAllowance, otShift, or holidayWork for a
    worked Sunday / holiday (an off_day record, 2026-12-02)."""
    if source_type_or_ot_type in (SOURCE_ALLOWANCE, OvertimeRecord.OT_TYPE_ALLOWANCE):
        return win.KIND_OT_ALLOWANCE
    if source_type_or_ot_type == OvertimeRecord.OT_TYPE_OFF_DAY:
        return win.KIND_HOLIDAY_WORK
    return win.KIND_OT_SHIFT


def is_off_day(record: OvertimeRecord | None) -> bool:
    """A worked Sunday / holiday / off Saturday served as a Type 2 item (off_day_work.py), not overtime."""
    return record is not None and record.ot_type == OvertimeRecord.OT_TYPE_OFF_DAY


def record_rule_kind(record: OvertimeRecord) -> str:
    return rule_kind(record.ot_type)


def off_day_holidays(record: OvertimeRecord) -> dict:
    return holiday_names(record.date, record.date)


def off_day_title(record: OvertimeRecord, value=None, holidays: dict | None = None) -> str:
    """'Sunday work 1.00 · worked Sun 30 Nov' (the item's one-line name)."""
    names = holidays if holidays is not None else off_day_holidays(record)
    value = off_days.record_value(record) if value is None else value
    return f"{off_days.work_label(record.date, names)} {shifts_text(value)} · worked {short_day(record.date)}"


def rules_of(cfg: CompensationConfig | None = None) -> win.ExpiryRules:
    return win.rules_for(cfg)


def record_refusal(emp, record: OvertimeRecord | None, source_type: str, cfg: CompensationConfig, today=None):
    """Why `record` cannot be placed on a date at all (a ClaimError), or None. The open claim and the day are checked by
    the caller. With `today`, also the claim window (comp_window: requested by its end, else code `expired`)."""
    refused = _record_refusal(emp, record, source_type, cfg)
    if refused is None and today is not None:
        rules = rules_of(cfg)
        kind = record_rule_kind(record) if source_type == SOURCE_OVERTIME else rule_kind(source_type)
        if rules.is_expired(record.date, today, kind):
            what = (
                "this OT allowance"
                if source_type == SOURCE_ALLOWANCE
                else "this Sunday / holiday work"
                if is_off_day(record)
                else "this OT shift value"
            )
            refused = _error("expired", rules.expired_text(record.date, kind, what))
    return refused


def _off_day_refusal(record: OvertimeRecord):
    """Why a worked Sunday / holiday (an off_day record) cannot be placed at all, or None."""
    when = date_text(record.date)
    if not off_days.applies_on(record.date):
        return _error("not_eligible", f"The work of {when} follows the earlier rules: please contact HR about it.")
    if record.status != OvertimeRecord.STATUS_DETECTED:
        return _error("not_eligible", f"HR already decided the work of {when}.")
    if off_days.record_value(record) < off_days.QUARTER:
        return _error("not_eligible", f"The work of {when} is shorter than a quarter shift: no compensation.")
    return None


def _record_refusal(emp, record: OvertimeRecord | None, source_type: str, cfg: CompensationConfig):
    if record is None or record.employee_id != emp.id:
        return _error("not_found", "That overtime was not found.", 404)
    when = date_text(record.date)
    start = date_text(cut(cfg))
    if source_type == SOURCE_OVERTIME and is_off_day(record):
        return _off_day_refusal(record)
    if source_type == SOURCE_ALLOWANCE:
        if record.ot_type != OvertimeRecord.OT_TYPE_ALLOWANCE:
            return _error("not_eligible", f"The overtime of {when} is not a late-in allowance (Type 1).")
        if not record.allowance_minutes:
            return _error("not_eligible", f"The overtime of {when} earned no late-in allowance.")
        if record.status == OvertimeRecord.STATUS_REJECTED:
            return _error("not_eligible", f"HR decided the overtime of {when} is not compensated.")
        if not is_v2_allowance(record, cfg):
            return _error(
                "not_eligible",
                f"Before {start} the late-in allowance was applied automatically, so there is nothing to place.",
            )
        return None
    if record.ot_type != OvertimeRecord.OT_TYPE_SHIFT:
        return _error("not_eligible", f"The overtime of {when} is not shift compensation (Type 2).")
    if not is_v2_shift(record, cfg):
        return _error(
            "not_eligible", f"Before {start} OT shift compensation was given by HR: please contact HR about this day."
        )
    if record.status == OvertimeRecord.STATUS_REJECTED:
        return _error("not_eligible", f"HR decided the overtime of {when} is not compensated.")
    if record.status != OvertimeRecord.STATUS_DETECTED:
        return _error(
            "not_eligible", f"HR already decided the overtime of {when} (assigned or paid), so it cannot be placed."
        )
    if shift_value(record) <= 0:
        return _error("not_eligible", f"The overtime of {when} is shorter than a quarter shift: no shift value.")
    return None


def switch_refusal(
    source_type: str, cfg: CompensationConfig, *, assign: bool, master: bool | None = None, off_day: bool = False
):
    """The switches (a ClaimError switched_off 403, or None): the master switch, the type's own switch and the workflow
    the claim follows: Type 1 the Department Head's (HR's Type 1 assignment is decided at once, so needs none), Type 2 the
    Department Head-then-HR workflow for HR too (owner 2026-12-02: a Type 2 value is never applied at once). `off_day`: a
    worked Sunday / holiday (2026-12-02): the Sunday / holiday work switch and the Department Head-then-HR workflow, for
    HR too (it is never applied at once)."""
    from .compensation_shared import master_enabled

    if not (master_enabled() if master is None else master):
        return _error(
            "switched_off",
            "The OT / Compensation features are switched off in Settings > Payroll, so this can't be done right now.",
            403,
        )
    if off_day:
        if not cfg.holiday_work_enabled:
            return _error(
                "switched_off", "Sunday / holiday work compensation is switched off in Settings > Compensation.", 403
            )
        if not approval.get_config(T2_WORKFLOW).enabled:
            return _error("switched_off", "Compensation claims are switched off right now. Please contact HR.", 403)
        return None
    if source_type == SOURCE_ALLOWANCE and not cfg.allowance_enabled:
        return _error(
            "switched_off", "The OT late-in allowance (Type 1) is switched off in Settings > Compensation.", 403
        )
    if source_type == SOURCE_OVERTIME and not cfg.shift_enabled:
        return _error("switched_off", "OT shift compensation (Type 2) is switched off in Settings > Compensation.", 403)
    if not assign or source_type == SOURCE_OVERTIME:
        workflow = T1_WORKFLOW if source_type == SOURCE_ALLOWANCE else T2_WORKFLOW
        if not approval.get_config(workflow).enabled:
            if assign:
                return _error(
                    "switched_off",
                    "Compensation days decided by the Department Head and HR are switched off in Approval Workflow "
                    "Control, so OT shift compensation (Type 2) can't be sent right now.",
                    403,
                )
            return _error("switched_off", "Compensation claims are switched off right now. Please contact HR.", 403)
    return None


# ─────────────────────────── the days (calendar) ───────────────────────────


@dataclass
class AllowanceDay:
    """One day of the Type 1 calendar. `reason` refuses the day whatever the minutes; a `judged` day (it has come) is
    selectable only when its late minutes fit the allowance."""

    date: dt.date
    status: str = "none"
    label: str = ""
    reason: str | None = None
    judged: bool = False
    is_late: bool = False
    late_minutes: int | None = None
    first_punch: str | None = None
    last_punch: str | None = None
    earns: Decimal | None = None
    manual: bool = False

    def refusal_for(self, minutes: int | None) -> str | None:
        if self.reason:
            return self.reason
        if self.judged and minutes is not None and self.late_minutes is not None and self.late_minutes > minutes:
            return (
                f"Late by {self.late_minutes} min on this day: more than the {minutes} min allowance, so the day would "
                "still be Late."
            )
        return None

    def selectable_for(self, minutes: int | None) -> bool:
        return self.refusal_for(minutes) is None

    def to_json(self, minutes: int | None = None) -> dict:
        refusal = self.refusal_for(minutes)
        note = None
        if refusal is None and self.judged and self.late_minutes is not None:
            note = (
                f"Late by {self.late_minutes} min: the {minutes} min allowance covers it."
                if minutes is not None
                else f"Late by {self.late_minutes} min."
            )
        return {
            "date": self.date.isoformat(),
            "weekday": self.date.strftime("%a"),
            "status": self.status,
            "label": self.label,
            "selectable": refusal is None,
            "reason": refusal or note,
            "isLate": self.is_late,
            "lateMinutes": self.late_minutes,
            "firstPunch": self.first_punch,
            "lastPunch": self.last_punch,
            "earns": float(Decimal(self.earns).quantize(Decimal("0.01"))) if self.earns is not None else None,
            "manual": self.manual,
        }


STATUS_LABELS = {
    "present": "Present",
    "absent": "Absent",
    "half_shift": "Half Day",
    "on_leave": "On Leave",
    "holiday": "Holiday / week off",
}


def _late_minutes(rec, shift) -> int | None:
    """How late the stored day's first punch was, in whole minutes past the on-time limit the engine judged it against
    (attendance_final hands it back as arrival_deadline_secs: start + grace, or a company-announced late-in), else start +
    grace of the day's shift; at least 1 for a day marked Late. None without a punch or a shift."""
    if rec.first_punch is None:
        return None
    deadline = getattr(rec, "arrival_deadline_secs", None)
    if deadline is None:
        if shift is None or getattr(shift, "start_time", None) is None:
            return None
        start = shift.start_time.hour * 3600 + shift.start_time.minute * 60
        deadline = start + max(0, int(shift.grace_period_minutes or 0)) * 60
    first = rec.first_punch.hour * 60 + rec.first_punch.minute
    return max(1, first - int(deadline) // 60)


def _judged_records(emp, first: dt.date, last: dt.date, compute: bool) -> dict:
    """{date: AttendanceDayRecord} of [first, last] (days that have come). With `compute` the days are worked out again
    through the normal refresh path (compute_range_records: never a manual day; never a Payroll Done month), so each
    carries the on-time limit the engine judged it against; otherwise (or when that fails) the stored rows."""
    from .attendance_edit import lock_refusal
    from .attendance_final import compute_range_records
    from .models import AttendanceDayRecord

    out: dict = {}
    if first > last:
        return out
    if compute and emp.employment_type == "staff" and not lock_refusal(emp, first) and not lock_refusal(emp, last):
        try:
            with transaction.atomic():
                for rec in compute_range_records(emp, first, last):
                    out[rec.date] = rec
        except Exception:
            logger.exception("Working out the days of employee %s (%s..%s) failed", emp.pk, first, last)
            out = {}
    for rec in AttendanceDayRecord.objects.filter(employee=emp, date__range=(first, last)):
        out.setdefault(rec.date, rec)
    return out


def allowance_days(
    emp,
    first: dt.date,
    last: dt.date,
    today: dt.date,
    *,
    exclude_claim_id: int | None = None,
    check_window: bool = True,
    compute: bool = True,
    cfg: CompensationConfig | None = None,
    earned: dt.date | None = None,
) -> list[AllowanceDay]:
    """Every day of [first, last] for placing a Type 1 allowance (module docstring). A handful of queries, plus the days
    that have come worked out again (`compute`). `exclude_claim_id` leaves one claim out of the allowances already placed
    (the one being approved); `check_window=False` skips the 45 / 90 day window (an approval: waiting never expires).
    `earned` (the OT date): only the days of its claim window can be chosen (comp_window; status `outside_window`)."""
    from . import cl_balance
    from . import compensation_placement as places
    from .attendance_edit import lock_refusal
    from .attendance_final import _holiday_dates_for_month, _leave_dates_for_month
    from .models import BirthdayCompensationUse, EmployeeShiftAssignment
    from .shift_engine import _get_assignment_for_date, _get_shift_for_date

    cfg = cfg or CompensationConfig.get()
    start = cut(cfg)
    low, high = places.window(today)
    use_range = rules_of(cfg).use_range(earned, win.KIND_OT_ALLOWANCE) if earned is not None else None
    assignments = list(
        EmployeeShiftAssignment.objects.filter(employee=emp, effective_from__lte=last).select_related("shift")
    )
    names = holiday_names(first, last)
    declared: set = set()
    leave_days: set = set()
    month = first.replace(day=1)
    while month <= last:
        declared |= set(_holiday_dates_for_month(month.year, month.month))
        leave_days |= _leave_dates_for_month(emp, month.year, month.month)
        month = (month + timedelta(days=32)).replace(day=1)
    judged_from = max(first, low) if check_window else first
    records = _judged_records(emp, judged_from, min(last, today), compute)
    cl_days = {p.date for p in cl_balance.parts([emp.id], first, last).get(emp.id, [])}
    bday_days = set(
        BirthdayCompensationUse.objects.filter(
            employee=emp, use_date__range=(first, last), status__in=BirthdayCompensationUse.OPEN_STATUSES
        ).values_list("use_date", flat=True)
    )
    placed_t1 = HolidayWorkClaim.objects.filter(
        employee=emp, kind=HolidayWorkClaim.KIND_OT_ALLOWANCE, status__in=OPEN, use_date__range=(first, last)
    )
    if exclude_claim_id is not None:
        placed_t1 = placed_t1.exclude(pk=exclude_claim_id)
    placed_days = set(placed_t1.values_list("use_date", flat=True))
    days_off: dict = {}  # a full day of compensation given on a day still to come: no arrival to cover
    for c in places.open_placements(emp.id, first, last):
        day, shifts = places.placed_day(c)
        days_off[day] = days_off.get(day, ZERO) + Decimal(shifts)
    joined = parse_join_date(emp.join_date)
    locks: dict = {}

    out: list[AllowanceDay] = []
    d = first
    while d <= last:
        day = AllowanceDay(d)
        rec = records.get(d)
        if rec is not None:
            day.first_punch, day.last_punch = _hhmm(rec.first_punch), _hhmm(rec.last_punch)
            day.manual = rec.source == "manual"
        key = (d.year, d.month)
        if key not in locks:
            locks[key] = lock_refusal(emp, d)
        refused = None
        if joined is not None and d < joined:
            day.status, day.label = "not_joined", "Before joining"
            refused = f"{full_name(emp)} had not joined yet on this day."
        elif d.weekday() == 6:
            day.status, day.label = "off_day", "Sunday"
            refused = "A Sunday is a day off: there is no arrival to cover."
        elif d in declared:
            name = names.get(d) or "A company holiday"
            day.status, day.label = "off_day", name
            refused = f"{name} is a company holiday: there is no arrival to cover."
        elif d.weekday() == 5 and getattr(
            _get_assignment_for_date(emp, d, assignments=assignments), "saturday_off", False
        ):
            day.status, day.label = "off_day", "Off Saturday"
            refused = "Saturday is a day off on the shift: there is no arrival to cover."
        elif d < start:
            day.status, day.label = "before_start", f"Before {short_day(start)}"
            refused = f"OT allowances are placed on days from {date_text(start)} on."
        elif use_range is not None and not use_range[0] <= d <= use_range[1]:
            day.status, day.label = "outside_window", "Outside its window"
            refused = rules_of(cfg).outside_text(earned, d, win.KIND_OT_ALLOWANCE)
        elif locks[key]:
            day.status, day.label = "locked", "Payroll Done"
            refused = locks[key]
        elif check_window and d < low:
            day.status, day.label = "out_of_window", "Too far back"
            refused = f"An allowance can be placed at most {places.BACK_DAYS} days back: choose a later day."
        elif check_window and d > high:
            day.status, day.label = "out_of_window", "Too far ahead"
            refused = f"An allowance can be placed at most {places.AHEAD_DAYS} days ahead: choose an earlier day."
        elif d in placed_days:
            day.status, day.label = "placed", "Allowance placed"
            refused = "An OT allowance is already placed on this day (waiting or approved): choose another day."
        if refused is None:
            punched = rec is not None and bool(rec.first_punch or rec.total_punches)
            if d > today or (d == today and not punched):
                day.status = "future" if d > today else "today"
                day.label = "Still to come" if d > today else "Today"
                if d in cl_days:
                    day.status, day.label = "casual_leave", "Casual Leave"
                    refused = "Casual Leave is asked for or approved on this day: there is no arrival to cover."
                elif d in leave_days:
                    day.status, day.label = "on_leave", "On Leave"
                    refused = "Approved leave on this day: there is no arrival to cover."
                elif d in bday_days:
                    day.status, day.label = "birthday_comp", "Birthday Compensation"
                    refused = "Birthday Compensation is placed on this day: there is no arrival to cover."
                elif days_off.get(d, ZERO) >= Decimal("1.00"):
                    day.status, day.label = "comp_day", "Compensation day"
                    refused = "A full day of compensation is placed on this day: there is no arrival to cover."
            elif rec is None:
                day.label = "Not worked out yet"
                refused = "The attendance of this day has not been worked out yet."
            else:
                day.status = rec.status
                day.label = STATUS_LABELS.get(rec.status, rec.status.replace("_", " ").capitalize())
                day.earns = Decimal(rec.shifts_earned or 0)
                # today's day is still running: one morning punch reads Half Day until the second half is punched
                worked = rec.status == "present" if d < today else rec.status in ("present", "half_shift")
                if rec.source == "manual":
                    refused = "HR set the attendance of this day by hand, so an allowance cannot change it."
                elif rec.compensation_kind == "ot_allowance":
                    refused = "An OT allowance already covers this day's arrival."
                elif not worked:
                    refused = f"{day.label}: there is no late arrival to cover."
                elif not rec.is_late:
                    day.label = "On time"
                    refused = "On time (not marked Late): there is nothing to cover."
                else:
                    shift = _get_shift_for_date(emp, d, assignments=assignments)
                    late = _late_minutes(rec, shift)
                    day.is_late = True
                    if late is None:
                        refused = "No shift to measure this day's arrival from."
                    else:
                        day.judged = True
                        day.late_minutes = late
                        day.label = f"Late {late} min"
        day.reason = refused
        out.append(day)
        d += timedelta(days=1)
    return out


def shift_days(
    emp,
    first: dt.date,
    last: dt.date,
    today: dt.date,
    value: Decimal,
    *,
    exclude_claim_id: int | None = None,
    cfg: CompensationConfig | None = None,
    earned: dt.date | None = None,
    rule: str = win.KIND_OT_SHIFT,
):
    """compensation_placement.day_options for a Type 2 value placed whole: only a day that takes ALL of `value` is
    selectable (amounts = [value]); nothing before the cut; with `earned` (the OT date) only the days of its claim window
    (comp_window; status `outside_window`). `rule`: the claim window's rule kind (holidayWork for a worked Sunday /
    holiday, 2026-12-02)."""
    from . import compensation_placement as places

    cfg = cfg or CompensationConfig.get()
    start = cut(cfg)
    rules = rules_of(cfg)
    use_range = rules.use_range(earned, rule) if earned is not None else None
    value = Decimal(value).quantize(Decimal("0.01"))
    off_day = rule == win.KIND_HOLIDAY_WORK
    options = places.day_options(emp, first, last, today, left=value, exclude_claim_id=exclude_claim_id)
    for opt in options:
        if opt.date < start and opt.status not in ("off_day", "not_joined", "locked"):
            opt.status, opt.label = "before_start", f"Before {short_day(start)}"
            what = "Sunday / holiday work is" if off_day else "OT shift values are"
            opt.reason, opt.amounts, opt.suggested = (f"{what} placed on days from {date_text(start)} on.", (), None)
            continue
        if use_range is not None and not use_range[0] <= opt.date <= use_range[1] and opt.status != "off_day":
            opt.status, opt.label = "outside_window", "Outside its window"
            opt.reason, opt.amounts, opt.suggested = rules.outside_text(earned, opt.date, rule), (), None
            continue
        if not opt.amounts:
            continue
        if value in opt.amounts:
            opt.amounts, opt.suggested = (value,), value
        else:
            opt.amounts, opt.suggested = (), None
            whose = "the Sunday / holiday work's" if off_day else "the overtime's"
            opt.reason = (
                f"This day can take at most {shifts_text(opt.room)} shift: {whose} {shifts_text(value)} shift is "
                "placed whole on one day."
            )
    return options


def shift_day_json(opt) -> dict:
    """A Type 2 calendar day in the shape of the Type 1 days (isLate / lateMinutes null), plus amounts / room."""
    out = opt.to_json()
    out.update({"isLate": None, "lateMinutes": None})
    return out


DAY_CODES = {"locked": "locked", "outside_window": "day_outside_window"}


def allowance_day_refusal(
    emp, d: dt.date, minutes: int, today: dt.date, *, exclude_claim_id=None, check_window=True, earned=None
) -> tuple[str, str] | None:
    """(code, sentence) when a Type 1 allowance of `minutes` cannot be placed on `d` now, else None. Codes: locked,
    day_outside_window (outside the claim window of `earned`), day_not_eligible."""
    day = allowance_days(emp, d, d, today, exclude_claim_id=exclude_claim_id, check_window=check_window, earned=earned)[
        0
    ]
    refusal = day.refusal_for(minutes)
    if refusal is None:
        return None
    return DAY_CODES.get(day.status, "day_not_eligible"), f"{date_text(d)}: {refusal}"


def shift_day_refusal(
    emp, d: dt.date, value: Decimal, today: dt.date, earned=None, rule: str = win.KIND_OT_SHIFT
) -> tuple[str, str] | None:
    """(code, sentence) when the Type 2 `value` cannot be placed whole on `d` now, else None (codes as above)."""
    opt = shift_days(emp, d, d, today, value, earned=earned, rule=rule)[0]
    if opt.amounts:
        return None
    reason = opt.reason or "this day cannot take compensation."
    return DAY_CODES.get(opt.status, "day_not_eligible"), f"{date_text(d)}: {reason}"


def allowance_approval_problem(claim: HolidayWorkClaim) -> str | None:
    """Why an allowance placed on claim.use_date can no longer be approved (checked under the decision's locks, the
    claim itself left out), or None: the month is Payroll Done, the day became a day off / holds another allowance, or a
    day that has PASSED is no longer Late within the minutes (or was set by hand). A day still to come (today included)
    is not judged again: the date was chosen. The window is not checked again (a request does not expire by waiting)."""
    d = claim.use_date
    today = ist_today()
    day = allowance_days(claim.employee, d, d, today, exclude_claim_id=claim.pk, check_window=False)[0]
    if day.status in ("locked", "off_day", "not_joined", "placed", "before_start"):
        return f"{date_text(d)}: {day.reason} Reject this request; a new date can be chosen."
    if d < today:
        refusal = day.refusal_for(int(claim.minutes or 0))
        if refusal:
            return f"{date_text(d)}: {refusal} Reject this request; a new date can be chosen."
    return None


# ─────────────────────────── what is available (items) ───────────────────────────


def _status_label(status: str, *, for_role: str, use_date=None, expires=None) -> str:
    you = for_role == "employee"
    if status == EXPIRED:
        return f"Expired on {short_day(expires)}" if expires else "Expired"
    return {
        AVAILABLE: "Available",
        PENDING: "Waiting for your Department Head" if you else "Waiting for the Department Head",
        PENDING_HOD: "Waiting for your Department Head" if you else "Waiting for the Department Head",
        PENDING_HR: "Approved by your Department Head, waiting for HR"
        if you
        else "Approved by the Department Head, waiting for HR",
        USED: f"Used on {short_day(use_date)}" if use_date else "Used",
        PLACED: f"Applied on {short_day(use_date)}" if use_date else "Applied",
        AUTO: "Automatic (before the claim date)",
        CREDITED: "Added to the compensation balance",
        PAID: "Paid by HR",
        ASSIGNED: "Assigned by HR",
        NOT_COMPENSATED: "Not compensated (HR)",
    }.get(status, status)


def claim_block(c: HolidayWorkClaim | None, *, for_role: str, use_date=None, detail=None) -> dict | None:
    """The `claim` of an item: {id, status, statusLabel, stage, useDate, raisedByRole, requestedBy, reviewedBy,
    reviewComment, reviewedAt, createdAt, minutes, shifts, canWithdraw} and, since 2026-12-02, compDetail (the claim's
    complete details, compensation_detail.py: `detail`, read once for the whole list by items())."""
    if c is None:
        return None
    from . import compensation_placement as places

    pending = c.status == HolidayWorkClaim.STATUS_PENDING
    stage = (places.stage(c) if c.hr_step else places.STAGE_HOD) if pending else None
    day = c.use_date or use_date
    return {
        "id": c.id,
        "kind": c.kind,
        "status": c.status,
        "statusLabel": _claims().status_label(c, day if c.kind == HolidayWorkClaim.KIND_OT_ALLOWANCE else None),
        "stage": stage,
        "useDate": day.isoformat() if day else None,
        "raisedByRole": c.raised_by_role,
        "requestedBy": c.requested_by,
        "reviewedBy": c.reviewed_by,
        "reviewComment": c.review_comment,
        "reviewedAt": c.reviewed_at.isoformat() if c.reviewed_at else None,
        "createdAt": c.created_at.isoformat() if c.created_at else None,
        "minutes": c.minutes,
        "shifts": float(c.shifts) if c.shifts is not None else None,
        "canWithdraw": pending and (for_role == "hr" or c.raised_by_role == HolidayWorkClaim.RAISED_BY_EMPLOYEE),
        "compDetail": detail,
    }


def hod_json(emp, *, for_employee: bool = True) -> dict:
    """{name, canApprove, problem} of the employee's Department Head (problem: why nobody could approve a claim, worded
    for the employee or, `for_employee` False, for HR)."""
    from .hod_scope import effective_manager

    head = effective_manager(emp)
    problem = _claims().hod_problem(emp, for_employee=for_employee)
    return {
        "name": full_name(head.employee) if head is not None and head.employee_id else None,
        "canApprove": problem is None,
        "problem": problem,
    }


def record_status(
    r: OvertimeRecord,
    c: HolidayWorkClaim | None,
    cfg: CompensationConfig,
    assignments=None,
    value: Decimal | None = None,
    today: dt.date | None = None,
):
    """(status, useDate, value) of one OT record as an item: `c` is its latest claim (an open one first,
    compensation_claims.latest_claims_for_records); value = the allowance minutes (Type 1) or the shift value (Type 2,
    Decimal). (None, None, None) when the record is not an item (a Type 2 record before the cut, below a quarter shift, a
    legacy record, an allowance of 0 minutes). A rejected claim does not consume: the record is available again. `value`:
    the Type 2 shift value when the caller already worked it out (a list), else shift_value(r). With `today`, an item
    still available whose claim window has ended is EXPIRED (comp_window: nothing is written, it is computed)."""
    status, use_date, value = _record_status(r, c, cfg, assignments, value)
    if status == AVAILABLE and today is not None and rules_of(cfg).is_expired(r.date, today, rule_kind(r.ot_type)):
        status = EXPIRED
    return status, use_date, value


def _record_status(r, c, cfg, assignments=None, value=None):
    from . import compensation_placement as places
    from .overtime import next_working_day

    open_claim = c if c is not None and c.status in OPEN else None
    approved = open_claim is not None and open_claim.status == HolidayWorkClaim.STATUS_APPROVED
    if r.ot_type == OvertimeRecord.OT_TYPE_ALLOWANCE:
        if not r.allowance_minutes:
            return None, None, None
        minutes = int((open_claim.minutes if open_claim is not None else None) or r.allowance_minutes)
        if approved:
            return USED, open_claim.use_date or next_working_day(r.employee, r.date, assignments), minutes
        if open_claim is not None:
            return PENDING, open_claim.use_date, minutes
        if r.status == OvertimeRecord.STATUS_REJECTED:
            return NOT_COMPENSATED, None, minutes
        return (AVAILABLE if is_v2_allowance(r, cfg, assignments) else AUTO), None, minutes
    if is_off_day(r):
        # a worked Sunday / holiday (2026-12-02): its holiday_work claim (naming the row, or an older one of the same day)
        if not off_days.applies_on(r.date, cfg):
            return None, None, None
        if approved:
            return (PLACED if open_claim.use_date else CREDITED), open_claim.use_date, Decimal(open_claim.shifts)
        if open_claim is not None:
            stage = places.stage(open_claim) if open_claim.hr_step else places.STAGE_HOD
            status = PENDING_HR if stage == places.STAGE_HR else PENDING_HOD
            return status, open_claim.use_date, Decimal(open_claim.shifts)
        value = off_days.record_value(r)
        if value < off_days.QUARTER or r.status != OvertimeRecord.STATUS_DETECTED:
            return None, None, None
        return AVAILABLE, None, value
    if r.ot_type != OvertimeRecord.OT_TYPE_SHIFT or not is_v2_shift(r, cfg):
        return None, None, None
    if approved:
        return (PLACED if open_claim.use_date else CREDITED), open_claim.use_date, Decimal(open_claim.shifts)
    if open_claim is not None:
        stage = places.stage(open_claim) if open_claim.hr_step else places.STAGE_HOD
        status = PENDING_HR if stage == places.STAGE_HR else PENDING_HOD
        return status, open_claim.use_date, Decimal(open_claim.shifts)
    if value is None:
        value = shift_value(r)
    if r.status == OvertimeRecord.STATUS_ANNOUNCED:
        status = PAID if r.compensation_type == OvertimeRecord.TYPE_PAY else ASSIGNED
        return status, r.claim_date, (Decimal(r.shifts) if r.shifts is not None else value)
    if r.status == OvertimeRecord.STATUS_REJECTED:
        return NOT_COMPENSATED, None, value
    if value <= 0:
        return None, None, None  # below a quarter shift: nothing to place
    return AVAILABLE, None, value


# the statuses of an item still OPEN (the month view, comp_month_view: claimable, or a request still waiting)
OPEN_ITEM_STATUSES = (AVAILABLE, PENDING, PENDING_HOD, PENDING_HR)


def off_day_claims(emp, records) -> dict[int, HolidayWorkClaim]:
    """{off_day record id: the holiday_work claim of that day} for records no claim names (a claim raised before the
    row existed: an HR raise, the older app flow; one query). An open claim wins over a newer rejected one."""
    by_date = {r.date: r.id for r in records}
    out: dict[int, HolidayWorkClaim] = {}
    if not by_date:
        return out
    for c in HolidayWorkClaim.objects.filter(
        employee=emp, kind=HolidayWorkClaim.KIND_HOLIDAY_WORK, work_date__in=list(by_date)
    ).order_by("-id"):
        rid = by_date[c.work_date]
        current = out.get(rid)
        if current is None or (current.status not in OPEN and c.status in OPEN):
            out[rid] = c
    return out


def open_off_day_claim(record: OvertimeRecord) -> HolidayWorkClaim | None:
    """The waiting / approved claim of a worked Sunday / holiday: the one naming the row, else a holiday_work claim of
    the same day (raised before the row existed)."""
    found = _claims().open_claim_for_record(record.id)
    if found is not None:
        return found
    return (
        HolidayWorkClaim.objects.filter(
            employee_id=record.employee_id,
            kind=HolidayWorkClaim.KIND_HOLIDAY_WORK,
            work_date=record.date,
            status__in=OPEN,
        )
        .order_by("-id")
        .first()
    )


def items(
    emp,
    *,
    today: dt.date | None = None,
    cfg: CompensationConfig | None = None,
    for_role: str = "employee",
    view=None,
) -> dict:
    """{allowance, shift} blocks for one STAFF employee (see the module docstring and api-database-reference.md):
    allowance {enabled, available, availableMinutes, pending, used, items}, shift {enabled, available, availableShifts,
    pending, placed, items}; items newest first: the last HISTORY_DAYS days plus every item still available.

    `view` (a comp_month_view.MonthView: the employee apps, 2026-12-02): the items of that view instead (?month= = the
    items earned in that month, every status; the default = this month's items plus the previous month's still open while
    its claim deadline has not passed), the blocks counted over them, and the reply adds `view` (the months of the last
    year with their counts). Every item carries `earnedMonth`."""
    from .compensation_shared import master_enabled
    from .models import EmployeeShiftAssignment

    cfg = cfg or CompensationConfig.get()
    today = today or ist_today()
    start = cut(cfg)
    master = master_enabled()
    history_from = today - timedelta(days=HISTORY_DAYS)
    since = min(history_from, start - timedelta(days=rules.LOOKBACK_DAYS))
    if view is not None:
        since = view.since
    records = list(
        # all_objects: a worked Sunday / holiday (off_day, 2026-12-02) is a Type 2 item too
        OvertimeRecord.all_objects.filter(
            employee=emp,
            ot_type__in=(
                OvertimeRecord.OT_TYPE_ALLOWANCE,
                OvertimeRecord.OT_TYPE_SHIFT,
                OvertimeRecord.OT_TYPE_OFF_DAY,
            ),
            date__gte=since,
        )
        .select_related("employee")
        .order_by("-date", "-id")
    )
    assignments = list(EmployeeShiftAssignment.objects.filter(employee=emp).select_related("shift"))
    latest = _claims().latest_claims_for_records([r.id for r in records])
    latest.update(off_day_claims(emp, [r for r in records if is_off_day(r) and r.id not in latest]))
    off_names = holiday_names(min((r.date for r in records), default=today), today) if records else {}
    xr = rules_of(cfg)
    # what each record is as an item, then the ones listed (the history window, or the month view)
    rows = []
    counted = []
    for r in records:
        c = latest.get(r.id)
        status, use_date, value = record_status(r, c, cfg, assignments, today=today)
        if status is None:
            continue
        if view is not None:
            counted.append(r.date)
            never = xr.claim_by(r.date, rule_kind(r.ot_type)) is None
            if not view.keep(r.date, open_=status in OPEN_ITEM_STATUSES, never_expires=never):
                continue
        elif status != AVAILABLE and r.date < history_from:
            continue
        rows.append((r, c, status, use_date, value))
    # every listed item's claim with its complete details (compDetail, 2026-12-02), read once for the whole list: the
    # claims are this employee's and their OT records the ones listed (no query to find them again)
    by_id = {r.id: r for r in records}
    listed_claims = [row[1] for row in rows if row[1] is not None]
    for c in listed_claims:
        c.employee = emp
        if c.overtime_record_id in by_id:
            c.overtime_record = by_id[c.overtime_record_id]
    from . import compensation_detail

    details = compensation_detail.claim_details(listed_claims, today=today)
    staff_ok = emp.employment_type == "staff" and emp.status == "active"
    t1_on = switch_refusal(SOURCE_ALLOWANCE, cfg, assign=for_role == "hr", master=master) is None
    t2_on = switch_refusal(SOURCE_OVERTIME, cfg, assign=for_role == "hr", master=master) is None
    # a worked Sunday / holiday (2026-12-02): its own switch and the Department Head-then-HR workflow, for HR too
    hw_on = switch_refusal(SOURCE_OVERTIME, cfg, assign=False, master=master, off_day=True) is None
    hod_ok = for_role == "hr" or _claims().hod_problem(emp, for_employee=True) is None
    today_day = None

    t1: list[dict] = []
    t2: list[dict] = []
    for r, c, status, use_date, value in rows:
        kind = rule_kind(r.ot_type)
        window = xr.window(r.date, kind)
        base = {
            "recordId": r.id,
            "workDate": r.date.isoformat(),
            "extraMinutes": r.ot_minutes,
            "shiftEnd": _hhmm(r.shift_end_time),
            "lastPunch": _hhmm(r.last_punch_out),
            "lastPunchNextDay": bool(
                r.shift_end_time is not None
                and r.ot_minutes is not None
                and r.shift_end_time.hour * 60 + r.shift_end_time.minute + int(r.ot_minutes) >= 24 * 60
            ),
            "status": status,
            "statusLabel": _status_label(
                status, for_role=for_role, use_date=use_date, expires=window[1] if window else None
            ),
            "useDate": use_date.isoformat() if use_date else None,
            # the claim deadline (comp_window, Settings -> Compensation -> expiry; 2026-12-02): request it by expiresOn
            # (= claimBy) and use it on a day from usableFrom to usableUntil; null = it never expires (the rule off for
            # it) / any day. expiryLabel "Claim by 8 Dec (for a November day)"
            **xr.expiry_json(r.date, kind),
            "earnedMonth": f"{r.date.year:04d}-{r.date.month:02d}",
            "claim": claim_block(
                c, for_role=for_role, use_date=use_date, detail=details.get(c.id) if c is not None else None
            ),
        }
        if r.ot_type == OvertimeRecord.OT_TYPE_ALLOWANCE:
            can_claim = status == AVAILABLE and staff_ok and t1_on and hod_ok
            can_today = False
            if can_claim and xr.use_day_ok(r.date, today, kind):
                if today_day is None:
                    today_day = allowance_days(emp, today, today, today, cfg=cfg)[0]
                can_today = today_day.selectable_for(value)
            t1.append(
                {
                    "type": TYPE_ALLOWANCE,
                    "source": f"{SOURCE_ALLOWANCE}:{r.id}",
                    "minutes": value,
                    **base,
                    "givenBack": r.date < start and is_v2_allowance(r, cfg, assignments),
                    "canClaim": can_claim,
                    "canUseToday": can_today,
                    "title": f"OT allowance {value} min · earned {short_day(r.date)}",
                }
            )
            continue
        if is_off_day(r):
            # a worked Sunday / holiday / off Saturday (2026-12-02): a Type 2 item valued by the system; its claim is a
            # holiday_work claim (the Department Head, then HR). The apps print only statusLabel of the server's words
            # on the card: an available one names the day ("Sunday work"); every other state keeps its usual words
            label = off_days.work_label(r.date, off_names)
            if status == AVAILABLE:
                base["statusLabel"] = label
            base["extraMinutes"] = None
            t2.append(
                {
                    "type": TYPE_SHIFT,
                    "source": f"{SOURCE_OVERTIME}:{r.id}",
                    "shifts": float(Decimal(value).quantize(Decimal("0.01"))),
                    **base,
                    "canClaim": status == AVAILABLE and staff_ok and hw_on and hod_ok,
                    "canUseToday": False,
                    "title": off_day_title(r, value, off_names),
                    # additive (2026-12-02): what the item is (the HRMS and later app builds can name it)
                    "offDay": True,
                    "workKind": off_days.day_kind(r.date, off_names),
                    "workLabel": label,
                    "holidayName": off_names.get(r.date),
                    "compType": off_days.comp_type(r.date, off_names),
                    "suggestedShifts": float(Decimal(value).quantize(Decimal("0.01"))),
                }
            )
            continue
        t2.append(
            {
                "type": TYPE_SHIFT,
                "source": f"{SOURCE_OVERTIME}:{r.id}",
                "shifts": float(Decimal(value).quantize(Decimal("0.01"))),
                **base,
                "canClaim": status == AVAILABLE and staff_ok and t2_on and hod_ok,
                "canUseToday": False,
                "title": f"OT shift {shifts_text(value)} · overtime of {short_day(r.date)}",
                "offDay": False,
            }
        )
    t1_available = [i for i in t1 if i["status"] == AVAILABLE]
    t2_available = [i for i in t2 if i["status"] == AVAILABLE]
    extra = {}
    if view is not None:
        extra["view"] = view.to_json(listed_earned=[row[0].date for row in rows], counted_earned=counted)
    return {
        **extra,
        "allowance": {
            "enabled": t1_on,
            "available": len(t1_available),
            "availableMinutes": sum(i["minutes"] for i in t1_available),
            "pending": sum(1 for i in t1 if i["status"] == PENDING),
            "used": sum(1 for i in t1 if i["status"] == USED),
            "expired": sum(1 for i in t1 if i["status"] == EXPIRED),
            "items": t1,
        },
        "shift": {
            # the section is on while Type 2 OR Sunday / holiday work can be claimed (each item's canClaim says which)
            "enabled": t2_on or (hw_on and any(i.get("offDay") for i in t2)),
            "available": len(t2_available),
            "availableShifts": float(sum((Decimal(str(i["shifts"])) for i in t2_available), ZERO)),
            "pending": sum(1 for i in t2 if i["status"] in (PENDING_HOD, PENDING_HR)),
            "placed": sum(1 for i in t2 if i["status"] == PLACED),
            "expired": sum(1 for i in t2 if i["status"] == EXPIRED),
            "items": t2,
        },
    }


# ─────────────────────────── one source (the calendar's header) ───────────────────────────


def source_json(
    emp,
    source_type: str,
    record: OvertimeRecord,
    cfg: CompensationConfig,
    *,
    assign: bool,
    today: dt.date | None = None,
) -> dict:
    """{type, recordId, title, minutes | shifts, workDate, canClaim, refusal, refusalCode, expiresOn, claimBy, usableFrom,
    usableUntil, expiryLabel} of one source."""
    today = today or ist_today()
    off_day = source_type == SOURCE_OVERTIME and is_off_day(record)
    refused = record_refusal(emp, record, source_type, cfg, today=today)
    if refused is None:
        found = open_off_day_claim(record) if off_day else _claims().open_claim_for_record(record.id)
        if found is not None:
            refused = already_error(found, for_employee=not assign)
    if refused is None:
        refused = switch_refusal(source_type, cfg, assign=assign and not off_day, off_day=off_day)
    xr = rules_of(cfg)
    kind = record_rule_kind(record) if source_type == SOURCE_OVERTIME else rule_kind(source_type)
    out = {
        "type": source_type,
        "recordId": record.id,
        "workDate": record.date.isoformat(),
        # the claim deadline and the usable days (2026-12-02): expiresOn = claimBy, usableFrom / usableUntil, expiryLabel
        **xr.expiry_json(record.date, kind),
        "canClaim": refused is None,
        "refusal": refused.message if refused is not None else None,
        "refusalCode": refused.code if refused is not None else None,
    }
    if source_type == SOURCE_ALLOWANCE:
        out["minutes"] = int(record.allowance_minutes or 0)
        out["title"] = f"OT allowance of {out['minutes']} min earned on {short_day(record.date)}"
    elif off_day:
        names = off_day_holidays(record)
        value = off_days.record_value(record)
        out["shifts"] = float(value)
        out["title"] = f"{off_days.work_label(record.date, names)} {shifts_text(value)} from {short_day(record.date)}"
        out.update(
            {"offDay": True, "workLabel": off_days.work_label(record.date, names), "suggestedShifts": float(value)}
        )
    else:
        value = shift_value(record)
        out["shifts"] = float(value)
        out["title"] = f"OT shift {shifts_text(value)} from the overtime of {short_day(record.date)}"
    return out


def already_error(claim: HolidayWorkClaim, *, for_employee: bool):
    state = "waiting for approval" if claim.status == HolidayWorkClaim.STATUS_PENDING else "approved"
    who = "You already have" if for_employee else f"{full_name(claim.employee)} already has"
    when = f" on {date_text(claim.use_date)}" if claim.use_date else ""
    what = "the Sunday / holiday work" if claim.kind == HolidayWorkClaim.KIND_HOLIDAY_WORK else "the overtime"
    return _error(
        "already_claimed",
        f"{who} a claim{when} for {what} of {date_text(claim.work_date)} that is {state}.",
        409,
    )


# ─────────────────────────── raising / assigning ───────────────────────────


def _clean_reason(raw) -> str:
    text = " ".join(str(raw or "").split())
    if len(text) > MAX_REASON_LENGTH:
        raise _error("invalid", f"The reason can be at most {MAX_REASON_LENGTH} characters.")
    return text


def what_text(claim: HolidayWorkClaim) -> str:
    """'OT allowance 30 min on Wed 3 Dec' / 'OT shift 0.75 on Wed 3 Dec' (the readable `what` of a claim)."""
    if claim.kind == HolidayWorkClaim.KIND_OT_ALLOWANCE:
        if claim.use_date:
            return f"OT allowance {claim.minutes or 0} min on {short_day(claim.use_date)}"
        return f"OT allowance {claim.minutes or 0} min (the next working day after {short_day(claim.work_date)})"
    if claim.use_date:
        return f"OT shift {shifts_text(claim.use_shifts or claim.shifts)} on {short_day(claim.use_date)}"
    return f"OT shift credit {shifts_text(claim.shifts)} (overtime of {short_day(claim.work_date)})"


def _default_reason(claim: HolidayWorkClaim, record: OvertimeRecord, assign: bool, raised_by_hr: bool = False) -> str:
    worked = (
        f"Worked until {_hhmm(record.last_punch_out)} on {date_text(record.date)} "
        f"({record.ot_minutes} minutes past the shift end)."
    )
    if claim.kind == HolidayWorkClaim.KIND_OT_ALLOWANCE:
        placed = f" The {claim.minutes} min late-in allowance is placed on {date_text(claim.use_date)}."
    else:
        placed = f" {shifts_text(claim.shifts)} shift is placed on {date_text(claim.use_date)}."
    return worked + placed + (" Assigned by HR." if assign else " Raised by HR." if raised_by_hr else "")


def _notify_assigned(claim_id: int) -> None:
    try:
        from . import compensation_notices

        claim = HolidayWorkClaim.objects.select_related("employee").get(pk=claim_id)
        compensation_notices.claim_assigned(claim)
    except Exception:
        logger.exception("Could not notify the employee of the assigned claim %s", claim_id)


def legacy_use_date(employee, date, overtime_record=None):
    """An ot_allowance claim posted the OLD way (no date chosen: older app builds, the old raise-on-behalf call): for a
    record under the chosen-date rules, (record, the next working day after the OT date), which the caller places through
    create_claim (validated by the same day rule). None = not such a record (the old flow answers)."""
    cfg = CompensationConfig.get()
    record = overtime_record
    if record is None and isinstance(date, dt.date):
        record = OvertimeRecord.objects.filter(
            employee=employee, date=date, ot_type=OvertimeRecord.OT_TYPE_ALLOWANCE
        ).first()
    if record is None or record.employee_id != employee.id or not is_v2_allowance(record, cfg):
        return None
    from .overtime import next_working_day

    following = next_working_day(employee, record.date)
    if following is None:
        raise _error(
            "not_eligible",
            f"No working day follows {date_text(record.date)} within the next days, so the allowance has no day to "
            "apply to: choose a date instead.",
        )
    return record, following


def create_claim(
    *,
    employee: Employee,
    source,
    use_date,
    reason: str = "",
    raised_by_role: str,
    raised_by_name: str,
    request=None,
    assign: bool = False,
) -> HolidayWorkClaim:
    """Place a Type 1 allowance / a Type 2 shift value of one OT record on `use_date`. The employee (raised_by_role
    employee) or HR on their behalf raises a PENDING claim (Type 1: the Department Head; Type 2: the Department Head, then
    HR). `assign` (HR only) saves a Type 1 allowance APPROVED at once ("Assigned by HR <name>") and works the day out
    again when it has come. A Type 2 value is NEVER applied at once (owner 2026-12-02): with `assign` it is raised exactly
    like HR's claim on the employee's behalf - pending, the Department Head first (no_hod when there is none who may
    approve it), then HR; HR raising it is not the HR approval (the trail starts empty). Its final approval
    (compensation_claims.decide) writes the credit + debit and relaxes the day, as for the employee's own claim. Raises
    compensation_claims.ClaimError (codes invalid, not_found, not_staff, not_eligible, day_not_eligible, locked,
    already_claimed 409, no_hod 409, switched_off 403); nothing is saved then."""
    from . import compensation_claims as claims
    from . import compensation_placement as places

    source_type, record_id = parse_source(source)
    kind = claim_kind(source_type)
    if not isinstance(use_date, dt.date):
        raise _error("invalid", "useDate must be a date (YYYY-MM-DD).")
    if raised_by_role not in (HolidayWorkClaim.RAISED_BY_HR, HolidayWorkClaim.RAISED_BY_EMPLOYEE):
        raise _error("invalid", "raised_by_role must be hr or employee.")
    if (
        source_type == SOURCE_OVERTIME
        and OvertimeRecord.all_objects.filter(pk=record_id, ot_type=OvertimeRecord.OT_TYPE_OFF_DAY).exists()
    ):
        # a worked Sunday / holiday (2026-12-02): never applied at once, the Department Head then HR whoever raises it
        return create_off_day_claim(
            employee=employee,
            record_id=record_id,
            use_date=use_date,
            reason=reason,
            raised_by_role=raised_by_role,
            raised_by_name=raised_by_name,
            request=request,
        )
    if assign and raised_by_role != HolidayWorkClaim.RAISED_BY_HR:
        raise _error("invalid", "Only HR assigns compensation at once.", 403)
    for_employee = raised_by_role == HolidayWorkClaim.RAISED_BY_EMPLOYEE
    # owner 2026-12-02: a Type 2 value is never applied at once, whoever raises it. HR's "assign" (and any HR raise) is a
    # submission: the Department Head, then HR. Type 1 keeps HR's assignment at once.
    hr_send = source_type == SOURCE_OVERTIME and not for_employee
    if source_type == SOURCE_OVERTIME:
        assign = False
    cfg = CompensationConfig.get()
    today = ist_today()
    ctx = claims.context(for_employee=for_employee, today=today, cfg=cfg)
    err = claims._employee_error(employee, ctx) or switch_refusal(
        source_type, cfg, assign=assign or hr_send, master=ctx.master
    )
    if err:
        raise err
    text = _clean_reason(reason)

    # the chosen day worked out again first when it has come (never a manual day, never a Payroll Done month), outside
    # the locks; Type 1 judges it again under the locks (no write when nothing changed)
    if use_date <= today and source_type == SOURCE_OVERTIME:
        places.refresh_days(employee, use_date, use_date, today)

    with transaction.atomic():
        # the employee row first (the lock every balance change takes), then the record: the one lock order
        locked = (
            Employee.objects.select_for_update(of=("self",))
            .select_related("department", "designation", "branch")
            .filter(pk=employee.pk)
            .first()
        )
        if locked is None:
            raise _error("not_found", "Employee not found.", 404)
        record = (
            OvertimeRecord.objects.select_for_update(of=("self",))
            .select_related("employee")
            .filter(pk=record_id)
            .first()
        )
        refused = record_refusal(locked, record, source_type, cfg, today=today)
        if refused is not None:
            raise refused
        found = claims.open_claim_for_record(record.id)
        if found is not None:
            raise already_error(found, for_employee=for_employee)
        if not assign:
            problem = claims.hod_problem(locked, for_employee=for_employee)
            if problem:
                raise _error("no_hod", problem, 409)
        claim = HolidayWorkClaim(
            employee=locked,
            kind=kind,
            work_date=record.date,
            overtime_record=record,
            use_date=use_date,
            requested_by=raised_by_name,
            raised_by_role=raised_by_role,
            status=HolidayWorkClaim.STATUS_PENDING,
            approval_trail=[],
        )
        if source_type == SOURCE_ALLOWANCE:
            minutes = int(record.allowance_minutes or 0)
            if HolidayWorkClaim.objects.filter(
                employee=locked, kind=HolidayWorkClaim.KIND_OT_ALLOWANCE, status__in=OPEN, use_date=use_date
            ).exists():
                raise _error(
                    "already_claimed",
                    f"An OT allowance is already placed on {date_text(use_date)} (waiting or approved): choose another "
                    "day.",
                    409,
                )
            day_refused = allowance_day_refusal(locked, use_date, minutes, today, earned=record.date)
            claim.shifts, claim.minutes, claim.hr_step = ZERO, minutes, False
        else:
            value = shift_value(record)
            day_refused = shift_day_refusal(locked, use_date, value, today, earned=record.date)
            claim.shifts, claim.use_shifts, claim.hr_step = value, value, True
        if day_refused is not None:
            raise _error(*day_refused)
        if kind == HolidayWorkClaim.KIND_OT_SHIFT:
            # the relaxation the day will get (a working day, not already a full paid day, at most 1.00 in all)
            problem = claims._effects().check_claim_effects(claim)
            if problem:
                raise _error("day_not_eligible", problem)
        claim.reason = text or _default_reason(claim, record, assign, raised_by_hr=hr_send)
        if assign:
            # a Type 1 allowance only (a Type 2 value never comes here: see hr_send above)
            now = timezone.now()
            note = f"Assigned by HR {raised_by_name}"
            claim.status = HolidayWorkClaim.STATUS_APPROVED
            claim.reviewed_by = raised_by_name
            claim.reviewed_at = now
            claim.review_comment = note
            claim.approval_trail = [
                {
                    "role": approval.HR,
                    "decision": "approved",
                    "by": raised_by_name,
                    "at": now.isoformat(),
                    "comment": note,
                    "skipped": [approval.HOD],
                }
            ]
        try:
            with transaction.atomic():
                claim.save()
        except IntegrityError:
            # the database's own guards: one open claim per OT record, one open allowance per day
            raise _error("already_claimed", "This is already claimed: a claim for it is waiting or approved.", 409)
        if assign:
            transaction.on_commit(lambda cid=claim.id: claims._after_decided(cid))
            transaction.on_commit(lambda cid=claim.id: _notify_assigned(cid))
        else:
            approval.notify_new_request(
                claims.WORKFLOW, locked, claims.what_text(claim), obj=claim, dedupe=claims.hod_dedupe(claim)
            )
            if hr_send:
                # the employee hears that HR raised it for them (in-app + phone push, like every claim HR raises)
                claims._notify_employee_raised(claim)
    if request is not None:
        from .audit_utils import log_action

        log_action(
            request,
            "assign" if assign else "create",
            "compensation",
            record_id=claim.id,
            description=(
                f"{'Assigned' if assign else 'Raised'} {what_text(claim)} for {locked.employee_code} "
                f"(overtime of {record.date.isoformat()}, raised by {raised_by_role})"
            ),
            new_values={
                "kind": kind,
                "overtimeRecordId": record.id,
                "workDate": record.date.isoformat(),
                "useDate": use_date.isoformat(),
                "minutes": claim.minutes,
                "shifts": str(claim.shifts),
                "status": claim.status,
                "raisedByRole": raised_by_role,
                "assigned": assign,
                # a Type 2 value HR sent (2026-12-02): pending, the Department Head then HR
                **({"hrStep": True, "sentForApproval": True} if hr_send else {}),
            },
        )
    return claim


def create_relaxation_claim(
    *,
    employee: Employee,
    record: OvertimeRecord,
    use_date: dt.date,
    shifts: Decimal,
    raised_by_name: str,
    request=None,
) -> HolidayWorkClaim:
    """Type 2 Assign -> Relaxation through the older body ({records, mode: "relaxation"}, compensation_views._assign_one)
    of a record the chosen-date rules do not cover (before ot_claims_from). Owner 2026-12-02: a Type 2 value is never
    applied at once, so it is SENT as a pending ot_shift claim placing `shifts` on `use_date` (hr_step: the Department
    Head, then HR; the trail starts empty, so HR raising it is not the HR approval), exactly like a value placed on a date:
    the final approval (compensation_claims.decide) writes the credit, the debit dated `use_date` and relaxes that day.

    The caller holds the employee and record locks and has already checked the record (Type 2, still detected, staff),
    the claim date (the usable days / the OT month), the claim window and the day (compensation_apply.check_relaxation_day).
    Here: a Department Head who may approve it (no_hod 409), the workflow on (switched_off 403), no open claim
    (already_claimed 409), the record's credit covering `shifts` (not_eligible: the approval checks it again) and the
    chosen day (day_not_eligible). Raises ClaimError; nothing is saved then."""
    from . import compensation_claims as claims

    problem = claims.hod_problem(employee, for_employee=False)
    if problem:
        raise _error("no_hod", problem, 409)
    if not approval.get_config(T2_WORKFLOW).enabled:
        raise _error(
            "switched_off",
            "Compensation days decided by the Department Head and HR are switched off in Approval Workflow Control, so "
            "OT shift compensation (Type 2) can't be sent right now.",
            403,
        )
    found = claims.open_claim_for_record(record.id)
    if found is not None:
        raise already_error(found, for_employee=False)
    from . import compensation_placement as places

    if places.open_placements(employee.id, use_date, use_date):
        # one compensation per day, as on the calendar (a waiting one too: compensation_placement.day_options "placed")
        raise _error(
            "day_not_eligible",
            f"{date_text(use_date)}: compensation is already placed on this day (waiting or approved): choose another day.",
        )
    credit = shift_value(record)
    if credit <= 0:
        raise _error("not_eligible", f"The overtime of {date_text(record.date)} is shorter than a quarter shift.")
    shifts = Decimal(shifts).quantize(Decimal("0.01"))
    if shifts > credit:
        raise _error(
            "not_eligible",
            f"The overtime of {date_text(record.date)} earns at most {shifts_text(credit)} shift, so "
            f"{shifts_text(shifts)} cannot be given.",
        )
    claim = HolidayWorkClaim(
        employee=employee,
        kind=HolidayWorkClaim.KIND_OT_SHIFT,
        work_date=record.date,
        overtime_record=record,
        shifts=shifts,
        use_date=use_date,
        use_shifts=shifts,
        hr_step=True,
        requested_by=raised_by_name,
        raised_by_role=HolidayWorkClaim.RAISED_BY_HR,
        status=HolidayWorkClaim.STATUS_PENDING,
        approval_trail=[],
    )
    problem = claims._effects().check_claim_effects(claim)
    if problem:
        raise _error("day_not_eligible", problem)
    claim.reason = _default_reason(claim, record, False, raised_by_hr=True)
    try:
        with transaction.atomic():
            claim.save()
    except IntegrityError:
        raise _error("already_claimed", "This is already claimed: a claim for it is waiting or approved.", 409)
    approval.notify_new_request(
        claims.WORKFLOW, employee, claims.what_text(claim), obj=claim, dedupe=claims.hod_dedupe(claim)
    )
    claims._notify_employee_raised(claim)
    if request is not None:
        from .audit_utils import log_action

        log_action(
            request,
            "create",
            "compensation",
            record_id=claim.id,
            description=(
                f"Sent {shifts_text(claim.shifts)} shift of OT compensation (Type 2 Assign -> Relaxation) for "
                f"{employee.employee_code}: overtime of {record.date.isoformat()}, placed on {use_date.isoformat()}; "
                "waits for the Department Head, then HR"
            ),
            new_values={
                "kind": claim.kind,
                "overtimeRecordId": record.id,
                "workDate": record.date.isoformat(),
                "useDate": use_date.isoformat(),
                "shifts": str(claim.shifts),
                "status": claim.status,
                "raisedByRole": HolidayWorkClaim.RAISED_BY_HR,
                "hrStep": True,
                "sentForApproval": True,
            },
        )
    return claim


def _off_day_reason(claim: HolidayWorkClaim, record: OvertimeRecord, hr: bool) -> str:
    """The reason written when none was given: the day worked (the chosen day and the value are on the claim itself, and
    the Department Head's list prefixes them: compensation_claims.claim_json)."""
    punched = ""
    if record.last_punch_out and record.last_punch_out != dt.time(0, 0):
        punched = f" (last punch {_hhmm(record.last_punch_out)})"
    return f"Worked on {date_text(record.date)}{punched}; the value is the system's." + (" Raised by HR." if hr else "")


def create_off_day_claim(
    *,
    employee: Employee,
    record_id: int,
    use_date: dt.date,
    reason: str = "",
    raised_by_role: str,
    raised_by_name: str,
    request=None,
) -> HolidayWorkClaim:
    """A worked Sunday / holiday / off Saturday (an off_day record, off_day_work.py) placed WHOLE on a chosen day of its
    earned month: ONE holiday_work claim naming the record, shifts = use_shifts = the system value, hr_step (the
    Department Head, then HR: approval workflow compensation_placement), whoever raises it (HR's "assign" never applies
    it at once). The final approval writes the credit, a debit of the value on use_date and relaxes that day
    (compensation_claims.decide), exactly like a Sunday HR placed on a date. Raises ClaimError (codes as create_claim);
    nothing is saved then."""
    from . import compensation_claims as claims

    for_employee = raised_by_role == HolidayWorkClaim.RAISED_BY_EMPLOYEE
    cfg = CompensationConfig.get()
    today = ist_today()
    ctx = claims.context(for_employee=for_employee, today=today, cfg=cfg)
    err = claims._employee_error(employee, ctx) or switch_refusal(
        SOURCE_OVERTIME, cfg, assign=False, master=ctx.master, off_day=True
    )
    if err:
        raise err
    text = _clean_reason(reason)
    record = OvertimeRecord.all_objects.filter(pk=record_id, employee=employee).first()
    if record is not None and off_days.applies_on(record.date):
        # the worked day and the chosen day worked out again first (never a manual day / a Payroll Done month), outside
        # the locks, and the row brought in step with it: the value claimed is the system's value of NOW
        off_days.ensure_record(employee, record.date, today)
    if use_date <= today:
        from . import compensation_placement as places

        places.refresh_days(employee, use_date, use_date, today)

    with transaction.atomic():
        locked = (
            Employee.objects.select_for_update(of=("self",))
            .select_related("department", "designation", "branch")
            .filter(pk=employee.pk)
            .first()
        )
        if locked is None:
            raise _error("not_found", "Employee not found.", 404)
        record = (
            OvertimeRecord.all_objects.select_for_update(of=("self",))
            .select_related("employee")
            .filter(pk=record_id, ot_type=OvertimeRecord.OT_TYPE_OFF_DAY)
            .first()
        )
        if record is None or record.employee_id != locked.id:
            raise _error("not_found", "That Sunday / holiday work was not found (the punches may have changed).", 404)
        refused = record_refusal(locked, record, SOURCE_OVERTIME, cfg, today=today)
        if refused is not None:
            raise refused
        found = open_off_day_claim(record)
        if found is not None:
            raise already_error(found, for_employee=for_employee)
        # the Department Head step is mandatory, also when HR raises it (as for every placement on a date)
        problem = claims.hod_problem(locked, for_employee=for_employee)
        if problem:
            raise _error("no_hod", problem, 409)
        value = off_days.record_value(record)
        day_refused = shift_day_refusal(locked, use_date, value, today, earned=record.date, rule=win.KIND_HOLIDAY_WORK)
        if day_refused is not None:
            raise _error(*day_refused)
        claim = HolidayWorkClaim(
            employee=locked,
            kind=HolidayWorkClaim.KIND_HOLIDAY_WORK,
            work_date=record.date,
            overtime_record=record,
            shifts=value,
            use_date=use_date,
            use_shifts=value,
            hr_step=True,
            requested_by=raised_by_name,
            raised_by_role=raised_by_role,
            status=HolidayWorkClaim.STATUS_PENDING,
            approval_trail=[],
        )
        # the relaxation the day will get (a working day, not already a full paid day, at most 1.00 in all)
        problem = claims._effects().check_claim_effects(claim)
        if problem:
            raise _error("day_not_eligible", problem)
        claim.reason = text or _off_day_reason(claim, record, not for_employee)
        try:
            with transaction.atomic():
                claim.save()
        except IntegrityError:
            # the database's own guards: one open claim per record, one open holiday_work claim per day
            raise _error("already_claimed", "This is already claimed: a claim for it is waiting or approved.", 409)
        approval.notify_new_request(
            claims.WORKFLOW, locked, claims.what_text(claim), obj=claim, dedupe=claims.hod_dedupe(claim)
        )
        if not for_employee:
            claims._notify_employee_raised(claim)
    if request is not None:
        from .audit_utils import log_action

        log_action(
            request,
            "create",
            "compensation",
            record_id=claim.id,
            description=(
                f"Raised Sunday / holiday work {shifts_text(claim.shifts)} shift for {locked.employee_code}: worked "
                f"{record.date.isoformat()}, placed on {use_date.isoformat()} (raised by {raised_by_role})"
            ),
            new_values={
                "kind": claim.kind,
                "overtimeRecordId": record.id,
                "workDate": record.date.isoformat(),
                "useDate": use_date.isoformat(),
                "shifts": str(claim.shifts),
                "status": claim.status,
                "raisedByRole": raised_by_role,
                "hrStep": True,
            },
        )
    return claim


def head_name(emp) -> str | None:
    """The name of the employee's Department Head (the one a claim goes to first), or None when there is none."""
    from .hod_scope import effective_manager

    head = effective_manager(emp)
    return full_name(head.employee) if head is not None and head.employee_id else None


def is_applied(claim: HolidayWorkClaim) -> bool:
    """Whether a claim this module just saved is already decided (HR's Type 1 assignment); every other one was SENT."""
    return claim.status == HolidayWorkClaim.STATUS_APPROVED


def sent_json(claim: HolidayWorkClaim) -> dict:
    """The additive keys of a 201 answer (2026-12-02): {applied, sent, stage, hodName, approvalPath}. A Type 2 value (and a
    worked Sunday / holiday) is always SENT: stage "hod" (the Department Head first, then HR); HR's Type 1 assignment is
    applied at once (stage null)."""
    applied = is_applied(claim)
    two_steps = bool(claim.hr_step)
    return {
        "applied": applied,
        "sent": not applied,
        "stage": None if applied else "hod",
        "hodName": None if applied else head_name(claim.employee),
        "approvalPath": (
            "HR (applies at once)" if applied else "Department Head, then HR" if two_steps else "Department Head"
        ),
    }


def created_message(claim: HolidayWorkClaim, *, assign: bool) -> str:
    """The sentence the 201 answer carries. Only HR's Type 1 assignment says "Applied"; everything else was SENT, a Type 2
    value (owner 2026-12-02) and a worked Sunday / holiday to the Department Head, then HR, whoever raised it."""
    emp = claim.employee
    own = claim.raised_by_role == HolidayWorkClaim.RAISED_BY_EMPLOYEE
    if assign and is_applied(claim) and claim.kind == HolidayWorkClaim.KIND_OT_ALLOWANCE:
        return (
            f"Applied: the {claim.minutes} min OT allowance of {full_name(emp)} is placed on "
            f"{date_text(claim.use_date)}."
        )
    name = head_name(emp)
    if claim.kind == HolidayWorkClaim.KIND_HOLIDAY_WORK:
        # a worked Sunday / holiday (2026-12-02): never applied at once, the Department Head then HR
        who = name or ("your Department Head" if own else "the Department Head")
        if own:
            return f"Sent to {who} for approval, then HR."
        return (
            f"Sent to {who} for approval, then HR: {shifts_text(claim.shifts)} shift of Sunday / holiday work on "
            f"{date_text(claim.use_date)} for {full_name(emp)}."
        )
    if claim.kind == HolidayWorkClaim.KIND_OT_ALLOWANCE:
        return f"Sent to {name or 'your Department Head'} for approval."
    if own:
        return f"Sent to {name or 'your Department Head'} for approval, then HR."
    # a Type 2 value HR sent for the employee (2026-12-02): pending until the Department Head and then HR approve it
    return (
        f"Sent to {name or 'the Department Head'} for approval, then HR: {shifts_text(claim.use_shifts or claim.shifts)} "
        f"shift of OT compensation on {date_text(claim.use_date)} for {full_name(emp)}. It is applied to the attendance "
        "only after both approve."
    )


def calendar_window(
    today: dt.date, cfg: CompensationConfig, earned: dt.date | None = None, kind: str | None = None
) -> tuple[dt.date, dt.date]:
    """The days a claim may be placed on: the placement window, never before the cut and, for compensation earned on
    `earned`, only inside its claim window (comp_window). May be empty (low > high) when nothing can be chosen."""
    from . import compensation_placement as places

    low, high = places.window(today)
    low = max(low, cut(cfg))
    use_range = rules_of(cfg).use_range(earned, kind) if (earned is not None and kind) else None
    if use_range is not None:
        low, high = max(low, use_range[0]), min(high, use_range[1])
    return low, high
