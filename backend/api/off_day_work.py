"""
Sunday / holiday work valued by the system and claimed like a Type 2 OT shift (owner brief 2026-12-02).

A staff employee who works on a day off - a Sunday, a declared company holiday, or a Saturday their shift assignment marks
off (compensation_engine.is_off_day, the "off day" holiday work has always used) - gets ONE OvertimeRecord row of ot_type
"off_day" for that day (OvertimeRecord.OT_TYPE_OFF_DAY; hidden from OvertimeRecord.objects, read with all_objects). It is
NOT overtime: the row only carries the day into the employee apps' existing Type 2 screens (source "overtime:<id>",
ot_claims.py) so it can be claimed there.

Its VALUE is the engine's: the day's stored shifts (AttendanceDayRecord.shifts_earned, which follows the engine's punch
attribution, night shifts included) rounded DOWN to a quarter and capped at 1.00 (suggested_shifts); below a quarter there
is nothing (no row). The employee may claim only that value, whole, on a day of the earned month the calendar offers; the
claim is a holiday_work claim (so the reports, the payroll calendar and both apps' approval screens keep calling it Sunday
/ holiday compensation) naming the row (overtime_record), placed at once (use_date / use_shifts = the value) and decided by
the Department Head THEN HR (hr_step: approval workflow compensation_placement), whoever raised it.

The rows exist from CompensationConfig.off_day_claims_from (start(); 1 Oct 2026 = compensation_rules.AUTO_COMPENSATION_END
by default) on: days before it keep their old rules. They are kept in step by `sync_off_days` (the 15-minute OT detection job, overtime.run_detection_job, the
employee's own Type 2 list, and the HR raise paths through ensure_record): created for a newly worked off day, refreshed
when the day's value changes, removed when the day no longer qualifies - never while a claim naming the row is waiting or
approved (that claim keeps its figures; its approval checks the day again: compensation_claims._approval_problem).
Gated by the master switch and Settings -> Compensation -> Sunday / holiday work (holiday_work_enabled).
"""

from __future__ import annotations

import datetime as dt
import logging
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal

from django.db import transaction
from django.db.models import Exists, OuterRef

from . import compensation_rules as rules
from .clock import ist_today

logger = logging.getLogger(__name__)

ZERO = Decimal("0.00")
ONE = Decimal("1.00")
QUARTER = Decimal("0.25")
# the default first day whose work is valued and claimed this way (CompensationConfig.off_day_claims_from; days before
# keep their old rules)
OFF_DAY_FROM = rules.AUTO_COMPENSATION_END
# how far back the scheduled pass keeps the rows in step (the employee apps' history covers the last 90 days)
JOB_DAYS = 90
WORKED_STATUSES = ("present", "half_shift")

KIND_SUNDAY = "sunday"
KIND_HOLIDAY = "holiday"
KIND_OFF_SATURDAY = "off_saturday"


def start(cfg=None) -> dt.date:
    """The first day these rules cover (CompensationConfig.off_day_claims_from, 1 Oct 2026 by default)."""
    if cfg is None:
        from .models import CompensationConfig

        cfg = CompensationConfig.get()
    return getattr(cfg, "off_day_claims_from", None) or OFF_DAY_FROM


def applies_on(day: dt.date | None, cfg=None) -> bool:
    """Is the work of `day` valued by the system and claimed through the Type 2 screens (from start() on)? `cfg`: the
    config row when the caller has it (a loop)."""
    return day is not None and day >= start(cfg)


def quarters(value) -> Decimal:
    """`value` rounded DOWN to a quarter shift, never below 0 or above 1.00."""
    value = max(ZERO, min(ONE, Decimal(value or 0)))
    return (value / QUARTER).to_integral_value(rounding="ROUND_FLOOR") * QUARTER


def worked(rec) -> bool:
    """Does the stored day show work: present / half day with a punch, or a day HR set by hand as worked?"""
    if rec is None or rec.status not in WORKED_STATUSES:
        return False
    return bool(rec.first_punch or rec.total_punches or rec.source == "manual")


def value_of(rec) -> Decimal | None:
    """The system value of a worked day (the engine's shifts in quarters, at most 1.00), or None (not worked / below a
    quarter shift)."""
    if not worked(rec):
        return None
    value = quarters(rec.shifts_earned)
    return value if value >= QUARTER else None


def is_record(record) -> bool:
    from .models import OvertimeRecord

    return record is not None and record.ot_type == OvertimeRecord.OT_TYPE_OFF_DAY


def record_value(record) -> Decimal:
    return quarters(getattr(record, "suggested_shifts", None) or 0)


def day_kind(d: dt.date, holidays: dict) -> str:
    """'holiday' (a declared holiday, even on a Sunday) | 'sunday' | 'off_saturday'."""
    if d in holidays:
        return KIND_HOLIDAY
    return KIND_SUNDAY if d.weekday() == 6 else KIND_OFF_SATURDAY


def work_label(d: dt.date, holidays: dict) -> str:
    """'Sunday work' | 'Holiday work: Diwali' | 'Off Saturday work' (the item's short label)."""
    kind = day_kind(d, holidays)
    if kind == KIND_HOLIDAY:
        name = holidays.get(d)
        return f"Holiday work: {name}" if name else "Holiday work"
    return "Sunday work" if kind == KIND_SUNDAY else "Off Saturday work"


def comp_type(d: dt.date, holidays: dict) -> str:
    """The placements' compensation type (compensation_placement.TYPE_SUNDAY / TYPE_HOLIDAY)."""
    return "sunday" if day_kind(d, holidays) == KIND_SUNDAY else "holiday"


def gates(settings=None, config=None):
    """(settings, config) when the rows may be kept in step at all (the master switch and holiday work on), else None."""
    from .models import CompensationConfig, PayrollSettings

    settings = settings or PayrollSettings.get()
    if not settings.compensation_feature_enabled:
        return None
    config = config or CompensationConfig.get()
    if not config.holiday_work_enabled:
        return None
    return settings, config


@dataclass
class SyncResult:
    created: int = 0
    updated: int = 0
    deleted: int = 0

    def as_dict(self) -> dict:
        return {"created": self.created, "updated": self.updated, "deleted": self.deleted}


def _open_claim_exists():
    from .models import HolidayWorkClaim

    return Exists(
        HolidayWorkClaim.objects.filter(overtime_record_id=OuterRef("pk"), status__in=HolidayWorkClaim.OPEN_STATUSES)
    )


def sync_off_days(
    date_from: dt.date,
    date_to: dt.date,
    employee_ids=None,
    *,
    prune: bool = True,
    settings=None,
    config=None,
    force: bool = False,
) -> SyncResult:
    """Bring the off_day rows of [date_from, date_to] (never before start()) in step with the stored days of the
    active staff (all of them, or only `employee_ids`): create a row for every worked off day worth a quarter shift or
    more, refresh the value of a row whose day changed, and (with `prune`) remove a row whose day no longer qualifies.
    A row named by a waiting / approved claim is never changed or removed. Writes nothing when nothing differs; every
    write is conditional (a claim raised meanwhile freezes the row). `force` skips the switches (the HR raise paths
    check them themselves)."""
    from .attendance_final import _holiday_dates_for_month
    from .compensation_engine import is_off_day
    from .models import AttendanceDayRecord, Employee, EmployeeShiftAssignment, OvertimeRecord

    result = SyncResult()
    gated = gates(settings, config)
    if not force and gated is None:
        return result
    date_from = max(date_from, start(gated[1] if gated else config))
    if date_from > date_to:
        return result
    staff = Employee.objects.filter(status="active", employment_type="staff")
    if employee_ids is not None:
        staff = staff.filter(pk__in=list(employee_ids))
    employees = {e.pk: e for e in staff.only("id", "employment_type", "status")}
    if not employees:
        return result
    ids = list(employees)

    holidays: set = set()
    month = date_from.replace(day=1)
    while month <= date_to:
        holidays |= set(_holiday_dates_for_month(month.year, month.month))
        month = (month + timedelta(days=32)).replace(day=1)
    assignments: dict[int, list] = {}
    saturdays = any(
        (date_from + timedelta(days=i)).weekday() == 5 for i in range(min(7, (date_to - date_from).days + 1))
    )
    if saturdays:
        for a in EmployeeShiftAssignment.objects.filter(employee_id__in=ids, effective_from__lte=date_to).order_by(
            "effective_from"
        ):
            assignments.setdefault(a.employee_id, []).append(a)

    wanted: dict[tuple, dict] = {}
    for rec in AttendanceDayRecord.objects.filter(
        employee_id__in=ids, date__gte=date_from, date__lte=date_to, status__in=WORKED_STATUSES
    ).only("employee_id", "date", "status", "shifts_earned", "first_punch", "last_punch", "total_punches", "source"):
        d = rec.date
        off = d.weekday() == 6 or d in holidays
        if not off and d.weekday() == 5:
            off = is_off_day(employees[rec.employee_id], d, assignments.get(rec.employee_id, []))
        if not off:
            continue
        value = value_of(rec)
        if value is None:
            continue
        wanted[(rec.employee_id, d)] = {
            "suggested_shifts": value,
            "last_punch_out": rec.last_punch or rec.first_punch or dt.time(0, 0),
        }

    existing = {
        (r.employee_id, r.date): r
        for r in OvertimeRecord.all_objects.filter(
            employee_id__in=ids, date__gte=date_from, date__lte=date_to, ot_type=OvertimeRecord.OT_TYPE_OFF_DAY
        )
    }
    to_create = []
    to_update = []
    for key, values in wanted.items():
        row = existing.get(key)
        if row is None:
            to_create.append(
                OvertimeRecord(
                    employee_id=key[0],
                    date=key[1],
                    ot_type=OvertimeRecord.OT_TYPE_OFF_DAY,
                    status=OvertimeRecord.STATUS_DETECTED,
                    ot_minutes=0,
                    shift_end_time=None,
                    **values,
                )
            )
            continue
        changed = {f: v for f, v in values.items() if getattr(row, f) != v}
        if changed:
            to_update.append((row, changed))
    stale = [row.pk for key, row in existing.items() if key not in wanted] if prune else []
    if not (to_create or to_update or stale):
        return result
    with transaction.atomic():
        if to_create:
            # ON CONFLICT DO NOTHING: a row of the same day written a moment ago (another pass, or an OT row) wins
            to_create.sort(key=lambda row: (row.employee_id, row.date))
            created = OvertimeRecord.all_objects.bulk_create(to_create, ignore_conflicts=True)
            result.created = len(created)
        for row, changed in sorted(to_update, key=lambda pair: pair[0].pk):
            result.updated += (
                OvertimeRecord.all_objects.filter(pk=row.pk, status=OvertimeRecord.STATUS_DETECTED)
                .exclude(_open_claim_exists())
                .update(**changed)
            )
        if stale:
            victims = list(
                OvertimeRecord.all_objects.select_for_update()
                .filter(pk__in=stale, ot_type=OvertimeRecord.OT_TYPE_OFF_DAY, status=OvertimeRecord.STATUS_DETECTED)
                .exclude(_open_claim_exists())
                .order_by("pk")
                .values_list("pk", flat=True)
            )
            if victims:
                OvertimeRecord.all_objects.filter(pk__in=victims).delete()
                result.deleted = len(victims)
    return result


def record_for(emp, day: dt.date):
    """The off_day row of (emp, day), or None (no write)."""
    from .models import OvertimeRecord

    return OvertimeRecord.all_objects.filter(employee=emp, date=day, ot_type=OvertimeRecord.OT_TYPE_OFF_DAY).first()


def ensure_record(emp, day: dt.date, today: dt.date | None = None):
    """The off_day row of (emp, day) after working the day out again (never a manual day, never a Payroll Done month) and
    bringing the row in step (a write path: an HR raise, a claim, an approval). None = no work worth a quarter shift
    on record that day (or the day is not an off day / before start() / still to come)."""
    today = today or ist_today()
    if not applies_on(day) or day > today or emp.employment_type != "staff":
        return None
    from .attendance_edit import lock_refusal
    from .attendance_final import compute_range_records

    if not lock_refusal(emp, day):
        try:
            with transaction.atomic():
                compute_range_records(emp, day, day)
        except Exception:
            logger.exception("Working out the day %s of employee %s failed", day, emp.pk)
    try:
        sync_off_days(day, day, [emp.pk], force=True)
    except Exception:
        logger.exception("Bringing the Sunday / holiday work row of employee %s on %s in step failed", emp.pk, day)
    return record_for(emp, day)


def day_value(emp, day: dt.date) -> Decimal | None:
    """The system value of (emp, day) by its stored day alone (a row named by an open claim keeps its figures: an
    approval re-checks the day itself)."""
    from .models import AttendanceDayRecord

    return value_of(AttendanceDayRecord.objects.filter(employee=emp, date=day).first())


def stored_value(emp, day: dt.date) -> Decimal | None:
    """The system value of (emp, day) from its row, else from its stored day (no write): what a list shows."""
    rec = record_for(emp, day)
    if rec is not None:
        return record_value(rec)
    from .models import AttendanceDayRecord

    return value_of(AttendanceDayRecord.objects.filter(employee=emp, date=day).first())


def values_for(day: dt.date, employee_ids) -> dict[int, Decimal]:
    """{employee_id: the system value of `day`} for many employees (two queries, no write): the row when there is one,
    else the stored day. Employees with nothing worth a quarter shift are absent."""
    from .models import AttendanceDayRecord, OvertimeRecord

    ids = list(employee_ids)
    out: dict[int, Decimal] = {}
    for emp_id, value in OvertimeRecord.all_objects.filter(
        employee_id__in=ids, date=day, ot_type=OvertimeRecord.OT_TYPE_OFF_DAY
    ).values_list("employee_id", "suggested_shifts"):
        if value is not None and quarters(value) >= QUARTER:
            out[emp_id] = quarters(value)
    for rec in AttendanceDayRecord.objects.filter(employee_id__in=[i for i in ids if i not in out], date=day):
        value = value_of(rec)
        if value is not None:
            out[rec.employee_id] = value
    return out


def employee_values(emp, days) -> dict[dt.date, Decimal]:
    """{day: the system value} of one employee's days (two queries, no write); days worth less than a quarter shift are
    absent."""
    from .models import AttendanceDayRecord, OvertimeRecord

    days = list(days)
    out: dict[dt.date, Decimal] = {}
    if not days:
        return out
    for day, value in OvertimeRecord.all_objects.filter(
        employee=emp, date__in=days, ot_type=OvertimeRecord.OT_TYPE_OFF_DAY
    ).values_list("date", "suggested_shifts"):
        if value is not None and quarters(value) >= QUARTER:
            out[day] = quarters(value)
    for rec in AttendanceDayRecord.objects.filter(employee=emp, date__in=[d for d in days if d not in out]):
        value = value_of(rec)
        if value is not None:
            out[rec.date] = value
    return out


def run_job(today: dt.date | None = None) -> dict:
    """The scheduled pass (called by overtime.run_detection_job): the rows of the last JOB_DAYS days (never before
    start()) for every active staff member. Nothing while the master switch or holiday work is off."""
    if gates() is None:
        return {"skipped": True}
    today = today or ist_today()
    result = sync_off_days(today - timedelta(days=JOB_DAYS), today)
    return {"skipped": False, **result.as_dict()}


def refresh_employee(emp, today: dt.date | None = None) -> SyncResult | None:
    """The employee's own Type 2 list keeps their rows in step (create / update only, like
    overtime.refresh_employee_overtime): the last JOB_DAYS days."""
    if emp.employment_type != "staff" or emp.status != "active" or gates() is None:
        return None
    today = today or ist_today()
    return sync_off_days(today - timedelta(days=JOB_DAYS), today, [emp.pk], prune=False)
