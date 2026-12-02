"""
Compensation engine: what the attendance engine (attendance_final.compute_day_record) needs from the database to
judge a staff day with the OT / Compensation features. The arithmetic itself lives in compensation_rules.py (pure).

Everything here is gated, in this order, by
  1. the MASTER switch (PayrollSettings.compensation_feature_enabled): off = nothing here acts at all and, because the
     context is then empty, nothing is even queried;
  2. the feature's OWN switch (CompensationConfig.allowance_enabled / windows_enabled / birthday_enabled);
  3. the feature's `effective_from` date (never applied to an earlier day, so re-generating an old month cannot change);
  4. staff only (employment_type == "staff"), never production.
Relaxation top-ups (an OT relaxation HR assigned, a balance HR redeemed) are commitments HR already made, so they follow
the master switch only: switching a feature off later does not take back what was granted.

The claim workflow (2026-11-19 spec, from CompensationConfig.claims_from on; earlier days keep the old rules even when
recomputed):
  * Type 1: the late-in allowance of an OT day on/after claims_from applies to the next working day ONLY when the HOD
    APPROVED the employee's ot_allowance claim for that OT record (CompContext.allowance_claims, loaded once with the
    context); before claims_from it stays automatic, derived from the previous working day's extra work.
  * Birthday: a birthday on/after claims_from is judged NORMALLY from the punches (birthday_rule() -> "new"); an absent
    day / a day of approved leave becomes paid birthday leave in attendance_final. Before it the old automatic rule
    ("old": present, 1.00, whatever the punches) stays.

OT claims on a chosen date (owner brief 2026-11-30, ot_claims.py): from CompensationConfig.ot_claims_from no automatic
Type 1 allowance applies to any arrival; an allowance is placed on a chosen date (an approved ot_allowance claim with
use_date: CompContext.allowance_placed, loaded once with the context) and moves THAT day's limits by its minutes. A legacy
approved claim without use_date keeps its next working day.

No automatic compensation from 1 Oct 2026, EVER (owner decision 2026-12-01): compensation_rules.AUTO_COMPENSATION_END is
a code constant, so no Settings date brings the automatic rules back. The automatic next-day allowance only ever applies
to an arrival before it (an arrival from it on is relaxed only by an approved claim or a placement), and a birthday from
it on never follows the old rule (CompensationConfig.birthday_claims_apply_on). Days before it keep exactly what the
automatic rules gave them, however often they are worked out again. Migration 0210 / auto_compensation_cleanup.py removed
what had already been stored from it on.

Query discipline: a bulk caller (compute_month_records / compute_range_records) builds ONE CompContext for its employee
and range - a fixed handful of queries whatever the number of days - and the day-level helpers below do no queries of
their own on that path. A single-day caller gets the same context built for just that day. A loop over MANY employees
(a roster day, a Report Log month, the sheet) builds the employee-independent part once (build_context with no
employee ids) and hands it to every employee's call, so the per-employee cost is the look-back alone.
"""

from collections import namedtuple
from dataclasses import dataclass, field, replace
from datetime import date as date_type, datetime, timedelta
from decimal import Decimal

from django.db.models import Q

from . import compensation_rules as rules
from .models import (
    AttendanceDayRecord,
    AttendanceLog,
    CompensationConfig,
    CompensationDayAnnouncement,
    CompensationLedger,
    CompensationRule,
    EmployeeShiftAssignment,
    OvertimeRecord,
)
from .shift_engine import _get_assignment_for_date, _t2s

KIND_OT_ALLOWANCE = "ot_allowance"
KIND_WINDOW_LATE_IN = "window_late_in"
KIND_WINDOW_EARLY_OUT = "window_early_out"
KIND_BIRTHDAY = "birthday"
KIND_RELAXATION = "relaxation"
# Birthday Compensation placed on a chosen date (2026-11-25, birthday_compensation.py): an approved use pays that day (or half)
# like a Casual Leave. Its own marker, so the calendars tell it apart from the birthday's own paid leave ("birthday"); every
# reader that looks for "birthday" in the marker (reports, MD analytics) still counts it as a paid birthday day.
KIND_BIRTHDAY_COMP = "birthday_comp"

# No automatic compensation on or after this day (see the module docstring; defined in the pure rules module so the models
# can read it too)
AUTO_COMPENSATION_END = rules.AUTO_COMPENSATION_END


@dataclass
class CompContext:
    """The compensation facts one compute call needs. An empty context (master off) switches everything off."""

    master: bool = False
    config: object = None
    allowance_rules: list = field(default_factory=list)  # enabled Type 1 rows, sort order
    # {(employee_id, date): [(Decimal shifts, label), ...]}: relaxation HR assigned or redeemed for that day
    relaxation: dict = field(default_factory=dict)
    # {date: stored ot_extra_minutes} for the LOOKBACK_DAYS before the range, for ONE employee; None = not prefetched
    # (a single-day caller). Whatever is stored, the previous day's figure is also re-derived from its punches and the
    # larger one counts (see previous_day_extra), so a stale record never costs anyone the allowance.
    ot_lookback: dict | None = None
    # The same facts for a whole ROSTER on one date (many employees, one day), loaded together the first time a late
    # arrival needs them. None = not a roster context.
    roster: "RosterLookback | None" = None
    # {(employee_id, OT date): (allowance minutes, extra minutes)} of the APPROVED ot_allowance claims whose OT date can
    # feed an arrival in the range (claim workflow: from claims_from on the allowance needs one). Loaded by build_context.
    allowance_claims: dict = field(default_factory=dict)
    # {(employee_id, date): BirthdayUseDay} of the APPROVED Birthday Compensation uses dated in the range (2026-11-25): the
    # day (or half) the engine pays like a Casual Leave. Loaded by build_context (one query); follows the master switch only.
    birthday_uses: dict = field(default_factory=dict)
    # {(employee_id, use_date): (allowance minutes, OT date, extra minutes)} of the APPROVED ot_allowance claims PLACED on a
    # chosen date in the range (OT claims v2, 2026-11-30, ot_claims.py). Loaded by build_context (one query); a granted
    # commitment, so it follows the master switch only.
    allowance_placed: dict = field(default_factory=dict)

    @property
    def allowance_on(self) -> bool:
        return bool(self.master and self.config is not None and self.config.allowance_enabled and self.allowance_rules)

    @property
    def allowance_possible(self) -> bool:
        """Can an arrival use a Type 1 allowance at all: the automatic rule is on (allowance_on), or an approved
        allowance claim feeds the range / is placed on a day of it (both follow the master switch only)."""
        return bool(
            self.allowance_on
            or (self.master and self.config is not None and (self.allowance_claims or self.allowance_placed))
        )

    @property
    def windows_on(self) -> bool:
        return bool(self.master and self.config is not None and self.config.windows_enabled)

    @property
    def birthday_on(self) -> bool:
        return bool(self.master and self.config is not None and self.config.birthday_enabled)


Punch = namedtuple("Punch", "date punch_time")  # what the shift engine reads of an AttendanceLog (a light stand-in)


def _stored_ot_lookback(emp, date_from: date_type) -> dict:
    """{date: ot_extra_minutes} of `emp`'s days in the LOOKBACK_DAYS before `date_from` that stored some."""
    return dict(
        AttendanceDayRecord.objects.filter(
            employee=emp,
            date__gte=date_from - timedelta(days=rules.LOOKBACK_DAYS),
            date__lt=date_from,
            ot_extra_minutes__gt=0,
        ).values_list("date", "ot_extra_minutes")
    )


class RosterLookback:
    """What the Type 1 allowance needs about the PREVIOUS working day of every employee of a roster on one date, loaded
    in three queries for the whole roster - and only the first time a late arrival asks for it (an on-time roster costs
    nothing): the stored OT figures, the shift assignments and the raw punches of the look-back window. Without this,
    each late arrival re-derived the previous day with up to four queries of its own."""

    def __init__(self, employee_ids, d: date_type):
        self.employee_ids = list(employee_ids)
        self.d = d
        self._loaded = False
        self._stored: dict = {}  # {employee_id: {date: minutes}}
        self._assignments: dict = {}  # {employee_id: [EmployeeShiftAssignment]}
        self._logs: dict = {}  # {employee_id: {date: [Punch]}}

    def _load(self) -> None:
        if self._loaded:
            return
        self._loaded = True
        ids = self.employee_ids
        # one day before the earliest previous working day too: cross-midnight punches are reattributed from p+1 to p
        first = self.d - timedelta(days=rules.LOOKBACK_DAYS + 1)
        for emp_id, day, minutes in AttendanceDayRecord.objects.filter(
            employee_id__in=ids, date__gte=first, date__lt=self.d, ot_extra_minutes__gt=0
        ).values_list("employee_id", "date", "ot_extra_minutes"):
            self._stored.setdefault(emp_id, {})[day] = minutes
        for a in (
            EmployeeShiftAssignment.objects.filter(employee_id__in=ids, effective_from__lte=self.d)
            .filter(Q(effective_to__isnull=True) | Q(effective_to__gte=first))
            .select_related("shift")
        ):
            self._assignments.setdefault(a.employee_id, []).append(a)
        for emp_id, day, punch_time in (
            AttendanceLog.objects.filter(employee_id__in=ids, date__gte=first, date__lte=self.d)
            .order_by("punch_time")
            .values_list("employee_id", "date", "punch_time")
        ):
            self._logs.setdefault(emp_id, {}).setdefault(day, []).append(Punch(day, punch_time))

    def facts(self, employee_id: int) -> tuple[list, dict, dict]:
        """(assignments, logs_by_date, {date: stored OT minutes}) of one employee of the roster."""
        self._load()
        return (
            self._assignments.get(employee_id, []),
            self._logs.get(employee_id, {}),
            self._stored.get(employee_id, {}),
        )


def with_lookback(ctx: CompContext, emp, date_from: date_type) -> CompContext:
    """`ctx` (an employee-independent context for a whole loop, build_context with no employee ids) for ONE employee of
    that loop: the same switches, rules and relaxation, plus - when the Type 1 allowance is on - that employee's stored
    OT of the days before `date_from`, so the first days of the range need no query of their own."""
    if not ctx.allowance_on:
        return ctx
    return replace(ctx, ot_lookback=_stored_ot_lookback(emp, date_from))


def build_context(settings, date_from: date_type, date_to: date_type, employee_ids=None, lookback_employee=None):
    """The context for [date_from, date_to]. `employee_ids` narrows the relaxation lookup (None = every employee: for a
    roster, or the employee-independent context of a loop that adds each employee's look-back with with_lookback).
    `lookback_employee` (one employee, month/range callers) also preloads the stored OT of the days before
    `date_from`, so the Type 1 allowance of the first days of the range needs no query."""
    if not getattr(settings, "compensation_feature_enabled", False):
        return CompContext()
    config = CompensationConfig.get()
    ctx = CompContext(master=True, config=config)
    if config.allowance_enabled:
        ctx.allowance_rules = list(
            CompensationRule.objects.filter(kind=CompensationRule.KIND_ALLOWANCE, enabled=True).order_by(
                "sort_order", "id"
            )
        )

    # Relaxation: an announced Type 2 record whose mode is relaxation (its claim date), and every ledger debit (a balance
    # redemption: its date). Both are plain rows HR wrote; the day is topped up from them whenever it is computed.
    ot_rows = OvertimeRecord.objects.filter(
        ot_type=OvertimeRecord.OT_TYPE_SHIFT,
        status=OvertimeRecord.STATUS_ANNOUNCED,
        compensation_type=OvertimeRecord.TYPE_RELAXATION,
        claim_date__gte=date_from,
        claim_date__lte=date_to,
        shifts__isnull=False,
    )
    # an `expired` debit (comp_expiry: the unused remainder of a credit whose claim window ended) is NOT a day taken: it
    # never tops a day up (2026-12-02 fix: it paid the deadline day)
    debits = CompensationLedger.objects.filter(
        entry_type=CompensationLedger.ENTRY_DEBIT, date__gte=date_from, date__lte=date_to
    ).exclude(source=CompensationLedger.SOURCE_EXPIRED)
    if employee_ids is not None:
        ot_rows = ot_rows.filter(employee_id__in=list(employee_ids))
        debits = debits.filter(employee_id__in=list(employee_ids))
    for emp_id, claim_date, shifts, ot_date in ot_rows.values_list("employee_id", "claim_date", "shifts", "date"):
        ctx.relaxation.setdefault((emp_id, claim_date), []).append(
            (Decimal(shifts), f"the overtime of {ot_date.strftime('%d %b %Y')}")
        )
    for emp_id, day, shifts in debits.values_list("employee_id", "date", "shifts"):
        ctx.relaxation.setdefault((emp_id, day), []).append((Decimal(shifts), "the compensation balance"))

    # an APPROVED allowance claim is a granted commitment: it follows the master switch only, never the allowance switch
    # (turning Type 1 off later stops new allowances, not the ones a Department Head already granted; review 2026-11-19)
    ctx.allowance_claims = _approved_allowance_claims(config, date_from, date_to, employee_ids)
    # an allowance placed on a chosen date (OT claims v2): the same commitment, read for the days of the range themselves
    # (never dated before ot_claims_from: a range that ends before it costs no query)
    if config.ot_claims_from is None or date_to >= config.ot_claims_from:
        ctx.allowance_placed = placed_allowances(date_from, date_to, employee_ids)
    # an APPROVED Birthday Compensation use is a granted commitment too (the Department Head and HR approved it): the master
    # switch only, never the birthday switch
    if birthday_uses_possible(config, date_to):
        ctx.birthday_uses = approved_birthday_uses(date_from, date_to, employee_ids)

    if lookback_employee is not None and config.allowance_enabled:
        ctx.ot_lookback = _stored_ot_lookback(lookback_employee, date_from)
    return ctx


def _approved_allowance_claims(config, date_from: date_type, date_to: date_type, employee_ids=None) -> dict:
    """{(employee_id, OT date): (minutes, extra)} of the approved ot_allowance claims whose OT date may feed an arrival in
    [date_from, date_to] (the previous working day lies up to LOOKBACK_DAYS back). One query; none at all when every
    arrival of the range still follows the old automatic rule (the range ends before claims_from AND before
    AUTO_COMPENSATION_END: from that day on an arrival's allowance can only come from a claim, whatever its OT date). Only
    the LEGACY claims (no use_date: approved under the 2026-11-19 flow, they keep their next working day); a claim placed
    on a chosen date is placed_allowances'."""
    from .models import HolidayWorkClaim

    if rules.automatic_compensation_on(date_to) and config.claims_from is not None and date_to <= config.claims_from:
        return {}
    rows = HolidayWorkClaim.objects.filter(
        kind=HolidayWorkClaim.KIND_OT_ALLOWANCE,
        status=HolidayWorkClaim.STATUS_APPROVED,
        use_date__isnull=True,
        work_date__gte=date_from - timedelta(days=rules.LOOKBACK_DAYS + 1),
        work_date__lt=date_to,
    )
    if employee_ids is not None:
        rows = rows.filter(employee_id__in=list(employee_ids))
    out: dict = {}
    for emp_id, day, minutes, record_minutes, extra in rows.values_list(
        "employee_id", "work_date", "minutes", "overtime_record__allowance_minutes", "overtime_record__ot_minutes"
    ):
        out[(emp_id, day)] = (int(minutes or record_minutes or 0), int(extra or 0))
    return out


def placed_allowances(date_from: date_type, date_to: date_type, employee_ids=None) -> dict:
    """{(employee_id, use_date): (minutes, OT date, extra minutes)} of the APPROVED ot_allowance claims placed on a chosen
    day in [date_from, date_to] (OT claims v2, 2026-11-30). One query; at most one per employee and day (the database's
    uniq_open_ot_allowance_per_day)."""
    from .models import HolidayWorkClaim

    rows = HolidayWorkClaim.objects.filter(
        kind=HolidayWorkClaim.KIND_OT_ALLOWANCE,
        status=HolidayWorkClaim.STATUS_APPROVED,
        use_date__gte=date_from,
        use_date__lte=date_to,
    )
    if employee_ids is not None:
        rows = rows.filter(employee_id__in=list(employee_ids))
    out: dict = {}
    for emp_id, day, ot_date, minutes, record_minutes, extra in rows.values_list(
        "employee_id",
        "use_date",
        "work_date",
        "minutes",
        "overtime_record__allowance_minutes",
        "overtime_record__ot_minutes",
    ):
        out[(emp_id, day)] = (int(minutes or record_minutes or 0), ot_date, int(extra or 0))
    return out


# ── Birthday Compensation placed on a chosen date ───────────────────────────


@dataclass(frozen=True)
class BirthdayUseDay:
    """The approved Birthday Compensation of one employee on one date: the halves it pays ({"first_half", "second_half"};
    a full day is both) and the birthdays it comes from (for the day's note)."""

    halves: frozenset
    birthdays: tuple


def birthday_uses_possible(config, date_to: date_type) -> bool:
    """Can a Birthday Compensation use be dated on or before `date_to` at all? Uses come only from birthdays under the
    new birthday rule (CompensationConfig.birthday_claims_apply_on) and lie in the birthday's month, so a range that ends
    before the month of the first such birthday has none: no query (the old-rule ranges cost what they always did). Every
    birthday from AUTO_COMPENSATION_END on follows the new rule, whatever the dates say."""
    if config is None or config.claims_from is None:
        return True
    first = min(
        d for d in (config.claims_from, config.birthday_claims_from, rules.AUTO_COMPENSATION_END) if d is not None
    )
    return date_to >= first.replace(day=1)


def approved_birthday_uses(date_from: date_type, date_to: date_type, employee_ids=None) -> dict:
    """{(employee_id, date): BirthdayUseDay} of the approved Birthday Compensation uses dated in [date_from, date_to]
    (one query; `employee_ids` narrows it)."""
    from .models import BirthdayCompensationUse

    rows = BirthdayCompensationUse.objects.filter(
        status=BirthdayCompensationUse.STATUS_APPROVED, use_date__gte=date_from, use_date__lte=date_to
    )
    if employee_ids is not None:
        rows = rows.filter(employee_id__in=list(employee_ids))
    halves: dict = {}
    birthdays: dict = {}
    for emp_id, day, portion, birthday in rows.values_list("employee_id", "use_date", "portion", "birthday"):
        key = (emp_id, day)
        covered = halves.setdefault(key, set())
        if portion == BirthdayCompensationUse.PORTION_FULL:
            covered.update(("first_half", "second_half"))
        else:
            covered.add(portion)
        if birthday not in birthdays.setdefault(key, []):
            birthdays[key].append(birthday)
    return {key: BirthdayUseDay(frozenset(halves[key]), tuple(sorted(birthdays[key]))) for key in halves}


def birthday_use_on(emp, d: date_type, ctx: CompContext):
    """The approved Birthday Compensation (BirthdayUseDay) `emp` placed on `d`, or None (no query: ctx.birthday_uses)."""
    if not ctx.master or emp.employment_type != "staff":
        return None
    return ctx.birthday_uses.get((emp.pk, d))


# ── announcements (legacy day exemptions + the new windows) ─────────────────


def announcement_applies(emp, ann) -> bool:
    """Scoping of a CompensationDayAnnouncement (Holiday's nullable-FK convention, plus an explicit employee list): it
    applies to `emp` when `emp` is listed, or when the list is empty and the branch / department (each null = anyone)
    match. `ann.employees` must be prefetched by a bulk caller."""
    listed = {e.pk for e in ann.employees.all()}
    if emp.pk in listed:
        return True
    if listed:
        return False
    if ann.branch_id and ann.branch_id != emp.branch_id:
        return False
    if ann.department_id and ann.department_id != emp.department_id:
        return False
    return True


def window_times(emp, announcements, ctx: CompContext):
    """(late_in_time, early_out_time) the announced windows allow `emp` today (each None when there is none). Needs the
    master switch and the windows switch. Several windows of one kind: the most generous (the latest arrival time, the
    earliest leaving time)."""
    if not ctx.windows_on:
        return None, None
    late = early = None
    for ann in announcements:
        if ann.kind not in (CompensationDayAnnouncement.KIND_LATE_IN, CompensationDayAnnouncement.KIND_EARLY_OUT):
            continue
        when = ann.allowed_time or ann.leave_until_time
        if when is None or not announcement_applies(emp, ann):
            continue
        if ann.kind == CompensationDayAnnouncement.KIND_LATE_IN:
            if late is None or when > late:
                late = when
        elif early is None or when < early:
            early = when
    return late, early


# ── working days ────────────────────────────────────────────────────────────


def is_off_day(emp, d: date_type, assignments=None) -> bool:
    """A day the employee is not expected: a Sunday, a declared company holiday, or a Saturday the shift assignment in
    force marks as off."""
    from .attendance_final import _holiday_dates_for_month

    if d.weekday() == 6 or d in _holiday_dates_for_month(d.year, d.month):
        return True
    if d.weekday() == 5:
        assignment = _get_assignment_for_date(emp, d, assignments=assignments)
        return bool(assignment is not None and assignment.saturday_off)
    return False


# ── OT measurement ──────────────────────────────────────────────────────────


def shift_end_secs(shift):
    """The REAL shift end in seconds since the shift day's midnight (an overnight shift ends the next calendar day, so
    its end is past 86400), or None when there is no shift to measure from."""
    if shift is None or shift.end_time is None or shift.start_time is None:
        return None
    end, start = _t2s(shift.end_time), _t2s(shift.start_time)
    return end + 86400 if end <= start else end


def ot_extra_for_day(day_secs, shift, off_day: bool) -> int:
    """Minutes of extra work the day shows: its last punch past the real shift end. 0 on a day off, with fewer than two
    punches (one punch says when someone arrived, not when they left), or without a shift."""
    if off_day or shift is None or len(day_secs) < 2:
        return 0
    end = shift_end_secs(shift)
    if end is None:
        return 0
    return rules.extra_minutes(day_secs[-1], end)


# ── Type 1: the next-day allowance ──────────────────────────────────────────


@dataclass(frozen=True)
class AllowanceGrant:
    minutes: int  # what the OT day earned
    source_date: date_type  # the previous working day it was earned on (placed: the OT day it was earned on)
    extra: int  # that day's extra minutes
    placed: bool = False  # True: an allowance placed on this chosen day (OT claims v2), not the next-day rule


def previous_day_extra(emp, p: date_type, settings, prefetch, ctx: CompContext) -> int:
    """Extra minutes worked on the working day `p` (the day before an arrival).

    A month / range caller (ctx.ot_lookback is not None) computes its days oldest first and keeps each result in
    `existing_day_records`, so a day inside its range is FRESH there; a day before the range comes from the preloaded
    look-back, and - when that holds 0, because the day may never have been recomputed since the late punches - from the
    punches the caller already prefetched (no query). A single-day caller (a dashboard / roster call) reads the stored
    figure and, when that is 0, re-derives it from the day's punches, so a stale record never costs anyone the allowance.
    A ROSTER caller (ctx.roster) does the same from facts loaded once for the whole roster (RosterLookback), so a late
    arrival costs it no query of its own."""
    prefetch = prefetch or {}
    existing = prefetch.get("existing_day_records")
    bulk = ctx.ot_lookback is not None
    assignments = prefetch.get("assignments")
    logs_by_date = prefetch.get("night_logs_by_date") if bulk else None
    if existing is not None and p in existing:
        stored = existing[p].ot_extra_minutes or 0
        if bulk:
            return stored
    elif bulk:
        stored = ctx.ot_lookback.get(p, 0)
    elif ctx.roster is not None:
        assignments, logs_by_date, stored_by_date = ctx.roster.facts(emp.pk)
        stored = stored_by_date.get(p, 0)
    else:
        stored = (
            AttendanceDayRecord.objects.filter(employee=emp, date=p).values_list("ot_extra_minutes", flat=True).first()
            or 0
        )
    if stored:
        return stored
    return _extra_from_punches(emp, p, settings, assignments, logs_by_date)


def _extra_from_punches(emp, p: date_type, settings, assignments, logs_by_date=None) -> int:
    """The day's extra minutes from its raw punches (what compute_day_record would store). `logs_by_date`, when the caller
    has prefetched every punch around `p`, avoids any query."""
    from .models import AttendanceLog
    from .shift_engine import _get_shift_for_date, resolve_day_punch_logs

    shift = _get_shift_for_date(emp, p, assignments=assignments)
    if shift is None:
        return 0
    if logs_by_date is not None:
        logs = list(logs_by_date.get(p, []))
    else:
        logs = list(AttendanceLog.objects.filter(employee=emp, date=p).order_by("punch_time"))
    if not logs:
        return 0
    logs = resolve_day_punch_logs(emp, p, logs, settings, assignments=assignments, logs_by_date=logs_by_date)
    secs = sorted(_t2s(log.punch_time) + 86400 * (log.date - p).days for log in logs)
    return ot_extra_for_day(secs, shift, is_off_day(emp, p, assignments))


def allowance_for_arrival(emp, d: date_type, ctx: CompContext, settings, prefetch=None):
    """The Type 1 allowance (AllowanceGrant) the arrival on working day `d` may use, or None. The OT day is the previous
    WORKING day (Sundays, company holidays and an off Saturday in between do not count).

    An OT day on/after CompensationConfig.claims_from gives an allowance only through an APPROVED ot_allowance claim for
    it (the minutes the claim carries; ctx.allowance_claims, no query here); a granted claim follows the master switch
    only: the allowance switch, its rules and its effective-from date (which switching it off and on again moves to that
    day) stop NEW automatic allowances, not granted ones (review 2026-11-19, correctness #11c). An earlier OT day keeps
    the old automatic rule: both days on or after the feature's effective-from date, the allowance its extra work earns,
    where extra work beyond the Type 2 threshold is Type 2's.

    OT claims v2 (owner brief 2026-11-30), in this order: (1) an allowance PLACED on `d` (an approved ot_allowance claim
    with use_date = d; ctx.allowance_placed) moves the limits by its minutes, whatever day it was earned on; (2) else a
    legacy approved claim WITHOUT use_date for the previous working day, as above; (3) the automatic rule only for an
    arrival before CompensationConfig.ot_claims_from (from that day on an allowance is a balance item placed on a chosen
    date, never automatic).

    And never for an arrival on/after AUTO_COMPENSATION_END (1 Oct 2026, a code constant, owner 2026-12-01): from that day
    on only (1) and (2) can relax an arrival, whatever the Settings dates say; (2) then also covers a legacy approved claim
    whose OT day is before claims_from (a granted claim, not the automatic rule)."""
    if not (ctx.master and ctx.config is not None):
        return None
    placed = ctx.allowance_placed.get((emp.pk, d))
    if placed is not None and placed[0] > 0:
        return AllowanceGrant(minutes=placed[0], source_date=placed[1], extra=placed[2], placed=True)
    automatic_era = rules.automatic_compensation_on(d)
    automatic = automatic_era and ctx.allowance_on and not ctx.config.ot_claims_apply_on(d)
    if not automatic and not ctx.allowance_claims:
        return None  # nothing granted for the range and no automatic rule for this arrival: no query below
    effective = ctx.config.allowance_effective_from
    assignments = (prefetch or {}).get("assignments")
    if effective and d < effective and not ctx.allowance_claims:
        return None  # only the automatic rule could apply, and not this early: no query below
    if is_off_day(emp, d, assignments):
        return None
    p = rules.previous_working_day(d, lambda day: is_off_day(emp, day, assignments))
    if p is None:
        return None
    if ctx.config.claims_apply_on(p) or not automatic_era:
        # an approved claim or nothing: the claim workflow's OT day, or any arrival from AUTO_COMPENSATION_END on
        claimed = ctx.allowance_claims.get((emp.pk, p))
        if claimed is None or claimed[0] <= 0:
            return None
        return AllowanceGrant(minutes=claimed[0], source_date=p, extra=claimed[1])
    # the old automatic rule (an OT day before claims_from): its own switch, rules and effective-from date, and only for
    # an arrival before ot_claims_from and before AUTO_COMPENSATION_END (`automatic`)
    if effective and (d < effective or p < effective):
        return None
    if not automatic:
        return None
    extra = previous_day_extra(emp, p, settings, prefetch, ctx)
    minutes = rules.allowance_minutes_for(extra, ctx.allowance_rules, max_extra=ctx.config.shift_min_extra_minutes)
    if minutes <= 0:
        return None
    return AllowanceGrant(minutes=minutes, source_date=p, extra=extra)


# ── birthday ────────────────────────────────────────────────────────────────


def _parse_join_date(raw):
    if not raw:
        return None
    text = str(raw).strip()
    for fmt in ("%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y"):
        try:
            return datetime.strptime(text[:10], fmt).date()
        except ValueError:
            continue
    return None


# before claims_from (and never from AUTO_COMPENSATION_END on): a paid full day whatever the punches (no detection)
BIRTHDAY_RULE_OLD = "old"
# from claims_from (and always from AUTO_COMPENSATION_END) on: a normal working day; absent / on approved leave = paid
# birthday leave
BIRTHDAY_RULE_NEW = "new"


def birthday_rule(emp, d: date_type, ctx: CompContext, assignments=None) -> str | None:
    """Which birthday rule covers `d` for this employee, or None when the birthday gives nothing: feature (and master)
    on, on or after the effective-from date, an active STAFF employee whose date of birth falls on `d` (29 Feb -> 28 Feb
    in a non-leap year), on a working day (a Sunday / holiday / off Saturday is already a day off; working it is ordinary
    holiday work) that is not before the employee joined. BIRTHDAY_RULE_NEW on/after CompensationConfig.claims_from (the
    day is judged from the punches: attendance_final makes an absent / on-leave birthday paid birthday leave, a worked one
    is a normal day with a credit to claim), BIRTHDAY_RULE_OLD before it (paid whatever the punches) - never for a
    birthday on/after AUTO_COMPENSATION_END (CompensationConfig.birthday_claims_apply_on says so whatever the dates)."""
    if not ctx.birthday_on:
        return None
    effective = ctx.config.birthday_effective_from
    if effective and d < effective:
        return None
    if emp.employment_type != "staff" or emp.status != "active":
        return None
    if not rules.is_birthday(emp.date_of_birth, d):
        return None
    joined = _parse_join_date(emp.join_date)
    if joined is not None and d < joined:
        return None
    if is_off_day(emp, d, assignments):
        return None
    # the birthday's own claims date (CompensationConfig.birthday_claims_from) may start the claim rules before
    # claims_from for birthdays only (owner 2026-11-25)
    return BIRTHDAY_RULE_NEW if ctx.config.birthday_claims_apply_on(d) else BIRTHDAY_RULE_OLD


def birthday_applies(emp, d: date_type, ctx: CompContext, assignments=None) -> bool:
    """Is `d` this employee's paid birthday leave WHATEVER the punches? Only under the old automatic rule (a birthday
    before CompensationConfig.claims_from, see birthday_rule). From claims_from on a birthday is paid only when it was not
    worked, which only the computed day knows: its compensation_kind is "birthday" (attendance_final)."""
    return birthday_rule(emp, d, ctx, assignments) == BIRTHDAY_RULE_OLD


def shift_working_minutes(shift) -> int:
    """The working length of a shift in minutes (end - start - lunch; an overnight shift ends the next day): what the
    Type 2 quarters rule divides by. 0 without a shift."""
    if shift is None:
        return 0
    return rules.working_minutes(shift.start_time, shift.end_time, getattr(shift, "lunch_duration_minutes", 0))


# ── relaxation top-up ───────────────────────────────────────────────────────


def relaxation_entries(emp, d: date_type, ctx: CompContext) -> list:
    return ctx.relaxation.get((emp.pk, d), []) if ctx.master else []


def relaxation_topup(base_shifts: Decimal, entries) -> tuple[Decimal, Decimal]:
    """(new total, added): the day's shifts raised by the relaxation entries but never above 1.00 (a staff day is one
    shift), so a relaxation never pays more than a full day."""
    total = Decimal(base_shifts)
    cap = Decimal("1.00")
    for shifts, _label in entries:
        total = min(cap, total + Decimal(shifts))
    return total, total - Decimal(base_shifts)


def status_for_total(total: Decimal) -> tuple[str, bool]:
    """(status, is_half_shift) of a day whose shifts total `total`: more than half a shift is a (reduced) present day
    like a quarter-shift arrival's 0.75, half or less is a half shift."""
    if total > Decimal("0.50"):
        return AttendanceDayRecord.STATUS_PRESENT, False
    return AttendanceDayRecord.STATUS_HALF, True
