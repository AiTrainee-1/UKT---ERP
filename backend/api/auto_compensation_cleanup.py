"""
No automatic compensation from 1 Oct 2026 (owner decision 2026-12-01): the clean-up of what was already stored.

compensation_rules.AUTO_COMPENSATION_END stops the automatic rules in the attendance engine from that day on: the next-day
Type 1 late-in allowance derived from the previous working day's extra work, and the old-rule birthday paid whatever the
punches. The days the engine had ALREADY stored from that day on still carry them, so exactly those days are worked out
again (compute_range_records for the one day) - never the rest of the month, whose days would pick up unrelated rule
changes:

  * an automatic late-in allowance: compensation_minutes > 0 and the note "... covered by the N min late-in allowance
    earned from ... of extra work on DD Mon" - EXCEPT a day whose allowance an approved claim gave: a legacy approved
    ot_allowance claim (no use_date) for that OT day, or an allowance placed on the day itself (use_date). The engine
    still applies those (compensation_engine.allowance_for_arrival), so they are left as they are;
  * an old-rule birthday: compensation_kind "birthday" with the note "Birthday: paid compensation leave for the whole
    day ...". The birthday then follows the claim rules: not worked = paid birthday leave, worked = a normal day.

A day HR set by hand (source manual) is never touched (compute_day_record would return it as it is anyway). Only
attendance_day_records change: no payroll (a generated or paid payroll stays exactly as it is until HR generates it
again), no ledger, no OT record, no claim, and nothing is sent (no WhatsApp, e-mail or push).

When: at the end of every `manage.py migrate` (after_migrate, a post_migrate receiver connected in apps.py), so the deploy
that applies migration 0210 (CompensationConfig.ot_claims_from -> 1 Oct 2026) runs it straight after. Not inside the
migration itself: the engine reads today's models, and a migration that ran it would fail the day a later migration of the
same deploy adds a column to a table the engine reads (Employee, AttendanceDayRecord, ...). Idempotent: once the days are
worked out again nothing matches, so every later run costs two queries and writes nothing; a run that failed is simply
retried by the next migrate. find_targets() is also what migration 0210 counts with (its own historical models).
"""

from __future__ import annotations

import logging
import re
import sys
from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import Decimal

from django.db import DEFAULT_DB_ALIAS, transaction

from .compensation_rules import AUTO_COMPENSATION_END, LOOKBACK_DAYS

logger = logging.getLogger(__name__)

# what the engine writes for an allowance from the previous working day (automatic, or a legacy approved claim) and for
# an old-rule birthday (attendance_final.compute_day_record)
ALLOWANCE_NOTE = "late-in allowance earned from"
BIRTHDAY_OLD_NOTE = "Birthday: paid compensation leave for the whole day"
_OT_DAY = re.compile(r"of extra work on (\d{1,2}) ([A-Za-z]{3})")
_MONTHS = {m: i for i, m in enumerate(("jan feb mar apr may jun jul aug sep oct nov dec").split(), start=1)}

CLAIM_KIND_OT_ALLOWANCE = "ot_allowance"
CLAIM_APPROVED = "approved"
MANUAL = "manual"


@dataclass
class Targets:
    """The stored days to work out again, each (employee_id, date)."""

    allowance: list = field(default_factory=list)
    birthday: list = field(default_factory=list)
    kept_claim: list = field(default_factory=list)  # allowance days an approved claim gave: left as they are
    manual: int = 0  # matching days HR set by hand: never touched

    @property
    def days(self) -> list:
        return sorted(set(self.allowance) | set(self.birthday))


def ot_day_of(note: str, arrival: date) -> date | None:
    """The OT day an allowance note names ("... of extra work on 30 Sep"), in the year that puts it before `arrival`;
    None when the note names none."""
    match = _OT_DAY.search(note or "")
    if match is None:
        return None
    month = _MONTHS.get(match.group(2).lower())
    if month is None:
        return None
    for year in (arrival.year, arrival.year - 1):
        try:
            day = date(year, month, int(match.group(1)))
        except ValueError:
            continue
        if day < arrival:
            return day
    return None


def find_targets(day_model, claim_model, since: date = AUTO_COMPENSATION_END) -> Targets:
    """The stored days on/after `since` that still carry an automatic allowance or an old-rule birthday (see the module
    docstring). `day_model` / `claim_model` are AttendanceDayRecord / HolidayWorkClaim: the live models, or a migration's
    historical ones (only fields that exist since migration 0166 are read). Three queries at most."""
    targets = Targets()
    days = day_model.objects.filter(date__gte=since)
    allowance_rows = list(
        days.filter(compensation_minutes__gt=0, compensation_note__contains=ALLOWANCE_NOTE).values_list(
            "employee_id", "date", "compensation_note", "source"
        )
    )
    for emp_id, day, source in days.filter(
        compensation_kind="birthday", compensation_note__contains=BIRTHDAY_OLD_NOTE
    ).values_list("employee_id", "date", "source"):
        if source == MANUAL:
            targets.manual += 1
        else:
            targets.birthday.append((emp_id, day))

    employee_ids = {emp_id for emp_id, _d, _n, source in allowance_rows if source != MANUAL}
    legacy: set = set()  # (employee_id, OT date) of approved claims without use_date: their next working day
    placed: set = set()  # (employee_id, use_date) of approved claims placed on a chosen day
    if employee_ids:
        for emp_id, work_date, use_date in claim_model.objects.filter(
            kind=CLAIM_KIND_OT_ALLOWANCE, status=CLAIM_APPROVED, employee_id__in=employee_ids
        ).values_list("employee_id", "work_date", "use_date"):
            if use_date is None:
                legacy.add((emp_id, work_date))
            else:
                placed.add((emp_id, use_date))
    for emp_id, day, note, source in allowance_rows:
        if source == MANUAL:
            targets.manual += 1
            continue
        ot_day = ot_day_of(note, day)
        if ot_day is not None:
            from_claim = (emp_id, ot_day) in legacy
        else:  # a note without its OT day: any approved claim of the look-back keeps the day
            from_claim = any((emp_id, day - timedelta(days=n)) in legacy for n in range(1, LOOKBACK_DAYS + 2))
        if from_claim or (emp_id, day) in placed:
            targets.kept_claim.append((emp_id, day))
        else:
            targets.allowance.append((emp_id, day))
    return targets


@dataclass
class Result:
    found_allowance: int = 0
    found_birthday: int = 0
    kept_claim: int = 0
    manual: int = 0
    recomputed: int = 0  # days whose stored row changed
    unchanged: int = 0
    errors: int = 0
    now_late: int = 0  # not Late before, Late now
    lost_shift: int = 0  # fewer shifts earned (a quarter cut, a half day ...)
    shifts_lost: Decimal = Decimal("0.00")
    now_absent: int = 0
    now_half_day: int = 0
    other_changes: int = 0  # also changed something the allowance / birthday does not decide (a later rule change)
    still_automatic: int = 0  # should stay 0
    employees: set = field(default_factory=set)

    @property
    def found(self) -> int:
        return self.found_allowance + self.found_birthday

    def summary(self) -> str:
        return (
            f"No automatic compensation from {AUTO_COMPENSATION_END.isoformat()}: {self.found} stored day(s) found "
            f"({self.found_allowance} automatic late-in allowance, {self.found_birthday} old-rule birthday; "
            f"{self.kept_claim} allowance day(s) of approved claims kept, {self.manual} set by hand left alone); "
            f"{self.recomputed} worked out again and changed, {self.unchanged} unchanged, {self.errors} failed; "
            f"now Late {self.now_late}, fewer shifts {self.lost_shift} (-{self.shifts_lost} shift), now Half Day "
            f"{self.now_half_day}, now Absent {self.now_absent}, other fields changed {self.other_changes}, "
            f"still automatic {self.still_automatic}; {len(self.employees)} employee(s). Payroll not touched."
        )


# what the comparison reads of a stored day
_VERDICT = ("status", "shifts_earned", "is_late", "is_half_shift", "arrival_zone")
_COMPENSATION = ("compensation_kind", "compensation_minutes", "compensation_note")
_OTHER = ("early_leave", "penalty_early_out", "late_afternoon", "ot_extra_minutes", "first_punch", "last_punch")


def _snapshot(rec) -> dict:
    return {f: getattr(rec, f) for f in (*_VERDICT, *_COMPENSATION, *_OTHER)}


def run() -> Result:
    """Work the target days out again (see the module docstring) and say what changed. Each day in its own savepoint: a
    day that fails is logged and counted, the others go on."""
    from .attendance_final import compensation_prefetch_for_range, compute_range_records
    from .models import AttendanceDayRecord, Employee, HolidayWorkClaim, PayrollSettings

    targets = find_targets(AttendanceDayRecord, HolidayWorkClaim)
    result = Result(
        found_allowance=len(targets.allowance),
        found_birthday=len(targets.birthday),
        kept_claim=len(targets.kept_claim),
        manual=targets.manual,
    )
    days = targets.days
    if not days:
        return result
    birthday_days = set(targets.birthday)
    settings = PayrollSettings.get()
    first, last = min(d for _e, d in days), max(d for _e, d in days)
    prefetch = compensation_prefetch_for_range(settings, first, last)
    employee_ids = {emp_id for emp_id, _d in days}
    employees = Employee.objects.in_bulk(employee_ids)
    wanted = set(days)
    before = {
        (r.employee_id, r.date): _snapshot(r)
        for r in AttendanceDayRecord.objects.filter(employee_id__in=employee_ids, date__gte=first, date__lte=last)
        if (r.employee_id, r.date) in wanted
    }
    for emp_id, day in days:
        emp = employees.get(emp_id)
        old = before.get((emp_id, day))
        if emp is None or old is None:
            result.errors += 1
            continue
        try:
            with transaction.atomic():
                records = compute_range_records(emp, day, day, settings, comp_prefetch=prefetch)
        except Exception:
            logger.exception("Working out employee %s's %s again (no automatic compensation) failed", emp_id, day)
            result.errors += 1
            continue
        if not records:
            result.errors += 1
            continue
        new = _snapshot(records[0])
        if new == old:
            result.unchanged += 1
        else:
            result.recomputed += 1
            result.employees.add(emp_id)
        if new["is_late"] and not old["is_late"]:
            result.now_late += 1
        old_shifts, new_shifts = Decimal(old["shifts_earned"] or 0), Decimal(new["shifts_earned"] or 0)
        if new_shifts < old_shifts:
            result.lost_shift += 1
            result.shifts_lost += old_shifts - new_shifts
        if new["status"] == "absent" and old["status"] != "absent":
            result.now_absent += 1
        if new["status"] == "half_shift" and old["status"] != "half_shift":
            result.now_half_day += 1
        if any(new[f] != old[f] for f in _OTHER):
            result.other_changes += 1
        note = new["compensation_note"] or ""
        if (new["compensation_minutes"] or 0) > 0 and ALLOWANCE_NOTE in note and (emp_id, day) not in birthday_days:
            result.still_automatic += 1
        elif BIRTHDAY_OLD_NOTE in note:
            result.still_automatic += 1
    return result


def after_migrate(sender=None, using=DEFAULT_DB_ALIAS, plan=None, verbosity=1, stdout=None, **kwargs) -> None:
    """post_migrate receiver (apps.py): run() at the end of a real `migrate` (a flush sends the signal with no plan; a
    migrate that unapplied anything leaves the schema behind the models: both skipped). Never raises: a failure is logged
    and the next migrate tries again."""
    if plan is None or using != DEFAULT_DB_ALIAS or any(backwards for _migration, backwards in plan):
        return
    out = stdout or sys.stdout
    try:
        result = run()
    except Exception:
        logger.exception("Removing the automatic compensation stored from %s failed", AUTO_COMPENSATION_END)
        if verbosity:
            out.write(
                f"  Removing the automatic compensation stored from {AUTO_COMPENSATION_END.isoformat()} failed (see the "
                "log); the next migrate tries again.\n"
            )
        return
    if result.found:
        logger.info(result.summary())
        if verbosity:
            out.write(f"  {result.summary()}\n")
