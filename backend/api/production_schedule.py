"""
Production pay-cycle SCHEDULE (owner 2026-12-03): which dates each period of Weekly / BiWeekly / Monthly covers, over
time, so a cycle's period rule can be changed at any moment without overlaps, unintended gaps or duplicate payrolls, and
without touching anything finalized or paid.

    "Until a period is Done/Finalized I must be able to change payroll dates, timings and slab configurations without
    issues; the system realigns periods automatically without affecting finalized or paid records."

    rule        one cycle's period rule: the weekday its weeks start on, the first period start the periods are counted
                from (on that weekday) and the length (Weekly 7, BiWeekly 14, Monthly 28 days).
    history     PayrollSettings.prod_cycles[cycle]["history"]: [{"from", "weekStart", "firstStart", "days"}], oldest first,
                the settings_history.py pattern ("from" null = from the very beginning; the API calls it effectiveFrom).
                The rule in force on a day is the entry with the latest "from" on or before it; the LAST entry's rule is
                read from the live weekStart / anchorDate keys, so every older reader still sees the rule in force now.
                No history = the live rule for every day, exactly as before 2026-12-03.
    frontier    the cycle's last FINAL day: the latest end of a finalized period (ProductionPeriodClose) or of a payroll of
                the cycle marked Paid (production_coverage.FinalRule), never a Missed Payroll row. Nothing up to it ever
                changes; everything after it may be re-cut.
    changeover  a rule saved while the cycle has a frontier starts on F = frontier + 1. Its first period runs from F to the
                END of the first period of its own grid that starts on or after F (one longer period: Mon 16 - Mon 23 Nov
                when Monday weeks become Tuesday weeks after Sun 15 Nov was finalized), then its grid as usual; the old
                rule's period that would cross F is cut at F - 1. With no frontier the new rule simply replaces the old one.
    pointer     next_period(): the period holding frontier + 1 (never one ending on or before the frontier, never a
                finalized one); with nothing final yet, the period holding the first day generated on the cycle; on the
                very first run the most recent period that has ended (and for BiWeekly / Monthly never one before the
                first period start). Generate with no period, a period picked by hand and the automatic run all go
                through pick_period(), which refuses a pick that would leave unpaid days after the frontier unless the
                caller allows a gap.

Everything above the "database" line is pure (no queries): production_period.py builds its public helpers on it, so every
reader of resolve_cycle_period / is_cycle_period (payroll, the shift register, the salary reports) follows the history.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta

from . import settings_history
from .production_cycles import (
    CYCLE_DAYS,
    CYCLE_LABELS,
    WEEK_START_WEEKDAY,
    WEEKLY,
    cycle_config,
    cycle_history,
    normalize_week_start,
)

ONE_DAY = timedelta(days=1)
Range = tuple[date, date]
# 2000-01-03 was a Monday: the fixed reference a Weekly cycle with no date counts from (moved to the start weekday).
WEEKLY_REFERENCE = date(2000, 1, 3)
# the most periods any walk takes (a year of weeks): a loop over periods always ends
WALK_LIMIT = 60


class InvalidPeriodConfig(Exception):
    """Raised when the PayrollSettings period configuration is incomplete or invalid (e.g. BiWeekly with no first period
    start). Re-exported by production_period.py, where every caller imports it from."""


class ScheduleRefused(Exception):
    """An action on the schedule that cannot be done (answered with this plain message and `status`)."""

    def __init__(self, message: str, status: int = 409, details: dict | None = None):
        super().__init__(message)
        self.status = status
        self.details = details or {}


# ─────────────────────────────────────────────────────────────────────────────
#  Dates
# ─────────────────────────────────────────────────────────────────────────────


def fmt_day(day: date) -> str:
    from .production_coverage import fmt_day as _fmt

    return _fmt(day)


def fmt_range(start: date, end: date) -> str:
    from .production_coverage import fmt_range as _fmt

    return _fmt(start, end)


def back_to(day: date, week_start: str) -> date:
    """`day` moved BACK to the week start weekday (how a stored first period start has always been read)."""
    return day - timedelta(days=(day.weekday() - WEEK_START_WEEKDAY[week_start]) % 7)


def forward_to(day: date, week_start: str) -> date:
    """`day` moved FORWARD to the week start weekday (how a changed first period start is saved since 2026-12-03: a
    first period never starts before the date HR chose)."""
    return day + timedelta(days=(WEEK_START_WEEKDAY[week_start] - day.weekday()) % 7)


def anchor_of(cycle: str, week_start: str, first_start: date | None) -> date:
    """The date a rule's periods are counted from, on its start weekday. Weekly needs no date (any week on the weekday);
    BiWeekly and Monthly refuse without one."""
    if first_start is None:
        if cycle != WEEKLY:
            label = CYCLE_LABELS[cycle]
            raise InvalidPeriodConfig(
                f"Set the first period start date for {label} in Settings -> Production Payroll -> {label}."
            )
        first_start = WEEKLY_REFERENCE
    return back_to(first_start, week_start)


def rolling(ref: date, anchor: date, days: int) -> Range:
    """Fixed-length periods chained forwards and backwards from `anchor` (floor division: a day before it works too)."""
    index = (ref - anchor).days // days
    start = anchor + timedelta(days=index * days)
    return start, start + timedelta(days=days - 1)


def as_day(value) -> date | None:
    return settings_history.as_date(value)


# ─────────────────────────────────────────────────────────────────────────────
#  Rules and the schedule (pure)
# ─────────────────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Rule:
    """One period rule of a cycle, in force from `start` (None: from the very beginning) until the next rule's start."""

    cycle: str
    start: date | None
    week_start: str
    first_start: date | None

    @property
    def days(self) -> int:
        return CYCLE_DAYS[self.cycle]

    @property
    def anchor(self) -> date:
        return anchor_of(self.cycle, self.week_start, self.first_start)

    def same_grid(self, other: Rule) -> bool:
        """Do both rules cut exactly the same periods (same weekday, anchors a whole number of periods apart)?"""
        try:
            return self.week_start == other.week_start and (self.anchor - other.anchor).days % self.days == 0
        except InvalidPeriodConfig:
            return self.week_start == other.week_start and self.first_start == other.first_start

    def entry(self) -> dict:
        """The history entry of this rule (settings_history shape)."""
        return {
            "from": self.start.isoformat() if self.start else None,
            "weekStart": self.week_start,
            "firstStart": self.first_start.isoformat() if self.first_start else None,
            "days": self.days,
        }

    def text(self) -> str:
        """'Tuesday weeks' / 'BiWeekly periods counted from Mon 2 Nov 2026'."""
        from .production_cycles import WEEKDAYS

        weekday = self.week_start.capitalize() if self.week_start in WEEKDAYS else self.week_start
        if self.cycle == WEEKLY:
            return f"{weekday} weeks"
        try:
            return f"{weekday} weeks, counted from {fmt_day(self.anchor)}"
        except InvalidPeriodConfig:
            return f"{weekday} weeks, first period start not set"


def live_rule(ps, cycle: str, start: date | None = None) -> Rule:
    cfg = cycle_config(ps, cycle)
    return Rule(cycle, start, cfg.week_start, cfg.anchor_date)


def rules_of(ps, cycle: str) -> list[Rule]:
    """The cycle's rules, oldest first: the history (its last entry follows the live keys), or just the live rule."""
    entries = settings_history.entries(cycle_history(ps, cycle))
    if not entries:
        return [live_rule(ps, cycle)]
    rules: list[Rule] = []
    for index, entry in enumerate(entries):
        start = as_day(entry.get("from"))
        if index == len(entries) - 1:
            rule = live_rule(ps, cycle, start)
        else:
            rule = Rule(
                cycle,
                start,
                normalize_week_start(entry.get("weekStart")) or "monday",
                as_day(entry.get("firstStart")),
            )
        if rules and rules[-1].start == rule.start:
            rules[-1] = rule  # two entries of one date: the later one wins
        else:
            rules.append(rule)
    # the oldest rule reaches back to the very beginning
    first = rules[0]
    rules[0] = Rule(first.cycle, None, first.week_start, first.first_start)
    return rules


class Schedule:
    """Every period of one cycle, over time (the history's rules one after the other). Pure."""

    def __init__(self, cycle: str, rules: list[Rule]):
        self.cycle = cycle
        self.rules = rules

    @property
    def days(self) -> int:
        return CYCLE_DAYS[self.cycle]

    def _segment(self, day: date) -> int:
        found = 0
        for index, rule in enumerate(self.rules):
            if rule.start is None or rule.start <= day:
                found = index
        return found

    def rule_on(self, day: date) -> Rule:
        return self.rules[self._segment(day)]

    def changeover(self, index: int) -> Range | None:
        """The first period of rule `index` (one with a start date): from its start to the end of the first period of its
        grid that starts on or after it. None for the oldest rule."""
        rule = self.rules[index]
        if rule.start is None:
            return None
        held = rolling(rule.start, rule.anchor, rule.days)
        first_grid_start = rule.start if held[0] == rule.start else held[1] + ONE_DAY
        return rule.start, first_grid_start + timedelta(days=rule.days - 1)

    def period_of(self, day: date) -> Range:
        """The (start, end) -both inclusive- of the period that holds `day`."""
        index = self._segment(day)
        rule = self.rules[index]
        first = self.changeover(index)
        if first is not None and day <= first[1]:
            start, end = first
        else:
            start, end = rolling(day, rule.anchor, rule.days)
        if index + 1 < len(self.rules):
            cut = self.rules[index + 1].start - ONE_DAY
            if end > cut:
                end = cut
        return start, end

    def is_period(self, start: date, end: date) -> bool:
        return start <= end and self.period_of(start) == (start, end)

    def after(self, period: Range) -> Range:
        return self.period_of(period[1] + ONE_DAY)

    def before(self, period: Range) -> Range:
        return self.period_of(period[0] - ONE_DAY)

    def between(self, first: date, last: date) -> list[Range]:
        """Every period that touches [first, last], oldest first."""
        out = []
        period = self.period_of(first)
        while period[0] <= last:
            out.append(period)
            period = self.after(period)
        return out

    def ahead(self, period: Range, count: int) -> list[Range]:
        out = []
        for _ in range(count):
            period = self.after(period)
            out.append(period)
        return out


def schedule_of(ps, cycle: str) -> Schedule:
    return Schedule(cycle, rules_of(ps, cycle))


def history_json(ps, cycle: str) -> list[dict]:
    """The rules of the cycle for an API answer, oldest first (empty: never changed after a period was finalized)."""
    entries = settings_history.entries(cycle_history(ps, cycle))
    if not entries:
        return []
    out = []
    for rule in rules_of(ps, cycle):
        out.append(
            {
                "effectiveFrom": rule.start.isoformat() if rule.start else None,
                "weekStart": rule.week_start,
                "firstStart": rule.first_start.isoformat() if rule.first_start else None,
                "days": rule.days,
                "text": rule.text(),
            }
        )
    return out


def history_line(ps, cycle: str) -> str | None:
    """'Tuesday weeks from 16 Nov 2026; Monday weeks before.' (None: one rule for every day)."""
    rules = rules_of(ps, cycle)
    if len(rules) < 2:
        return None
    parts = []
    for rule in reversed(rules):
        if rule.start is None:
            parts.append(f"{rule.text()} before")
        else:
            parts.append(f"{rule.text()} from {fmt_day(rule.start)}")
    return "; ".join(parts) + "."


# ─────────────────────────────────────────────────────────────────────────────
#  The database: frontier, drafts, pointer
# ─────────────────────────────────────────────────────────────────────────────


def _ist_today() -> date:
    # read through production_period so a test that freezes production_period.ist_today freezes this too
    from . import production_period

    return production_period.ist_today()


def cycle_rows(cycle: str):
    """Production payroll rows generated on the cycle, never a Missed Payroll row (that page owns them)."""
    from .models import Payroll

    return Payroll.objects.filter(
        salary_mode=Payroll.SALARY_MODE_SHIFT, pay_cycle=cycle, period_start__isnull=False
    ).exclude(source=Payroll.SOURCE_MISSED_PAYROLL)


def frontier(cycle: str) -> date | None:
    """The cycle's last FINAL day (production_coverage.FinalRule: a period finalized with Payroll Done, or a payroll of the
    cycle marked Paid), never a Missed Payroll row. Company-wide: Payroll Done and Mark as Paid are."""
    from django.db.models import Max

    from .models import Payroll, ProductionPeriodClose

    closed = ProductionPeriodClose.objects.filter(cycle=cycle).aggregate(m=Max("period_end"))["m"]
    paid = cycle_rows(cycle).filter(payment_status=Payroll.PAYMENT_PAID).aggregate(m=Max("period_end"))["m"]
    found = [d for d in (closed, paid) if d is not None]
    return max(found) if found else None


def closed_periods(cycle: str) -> set[Range]:
    from .models import ProductionPeriodClose

    return set(ProductionPeriodClose.objects.filter(cycle=cycle).values_list("period_start", "period_end"))


def first_generated_day(cycle: str, branch_id: int | None = None) -> date | None:
    """The first day of the earliest period generated on the cycle (a login scoped to a branch: that branch's rows)."""
    from django.db.models import Min

    rows = cycle_rows(cycle)
    if branch_id is not None:
        rows = rows.filter(employee__branch_id=branch_id)
    return rows.aggregate(m=Min("period_start"))["m"]


def first_period_floor(ps, cycle: str) -> date | None:
    """BiWeekly / Monthly: the first period start (a first run never pays a period before it). None for Weekly."""
    if cycle == WEEKLY:
        return None
    cfg = cycle_config(ps, cycle)
    if cfg.anchor_date is None:
        return None
    return anchor_of(cycle, cfg.week_start, cfg.anchor_date)


_UNSET = object()


def next_period(
    ps, cycle: str, today: date, branch_id: int | None = None, schedule: Schedule | None = None, edge=_UNSET
) -> Range:
    """The pointer: the period of the cycle due next (see the module docstring)."""
    schedule = schedule or schedule_of(ps, cycle)
    edge = frontier(cycle) if edge is _UNSET else edge
    if edge is not None:
        closed = closed_periods(cycle)
        period = schedule.period_of(edge + ONE_DAY)
        for _ in range(WALK_LIMIT):
            if period not in closed and period[1] > edge:
                break
            period = schedule.after(period)
        return period
    first = first_generated_day(cycle, branch_id)
    if first is not None:
        return schedule.period_of(first)
    current = schedule.period_of(today)
    latest = current if current[1] < today else schedule.period_of(current[0] - ONE_DAY)
    floor = first_period_floor(ps, cycle)
    if floor is not None and latest[0] < floor:
        return schedule.period_of(floor)
    return latest


def known_periods(cycle: str, first: date, last: date) -> set[Range]:
    """Periods generated or finalized on the cycle inside [first, last] (an earlier rule's periods stay reachable)."""
    from django.db.models import Q

    from .models import Payroll, ProductionPeriodClose
    from .production_period_workflow import cycle_q

    rows = (
        Payroll.objects.filter(salary_mode=Payroll.SALARY_MODE_SHIFT, period_start__gte=first, period_end__lte=last)
        .filter(cycle_q(cycle))
        .exclude(Q(source=Payroll.SOURCE_MISSED_PAYROLL))
        .values_list("period_start", "period_end")
        .distinct()
    )
    closes = ProductionPeriodClose.objects.filter(
        cycle=cycle, period_start__gte=first, period_end__lte=last
    ).values_list("period_start", "period_end")
    return set(rows) | set(closes)


def is_known_period(cycle: str, start: date, end: date) -> bool:
    return (start, end) in known_periods(cycle, start, end)


# ─────────────────────────────────────────────────────────────────────────────
#  Picking the period to generate (manual, no period, automatic: one helper)
# ─────────────────────────────────────────────────────────────────────────────


def not_a_period_message(schedule: Schedule, start: date, end: date) -> str:
    label = CYCLE_LABELS[schedule.cycle]
    found = schedule.period_of(start)
    return (
        f"{start.isoformat()} to {end.isoformat()} is not a {label} period under the current settings. "
        f"The {label} period containing {start.isoformat()} is {found[0].isoformat()} to {found[1].isoformat()}."
    )


def gap_days(cycle: str, schedule: Schedule, period: Range, edge: date | None) -> list[Range]:
    """The days after the frontier and before `period` that no payroll of the cycle would pay once `period` is generated
    (rows overlapping `period` are drafts it replaces). Empty without a frontier or when the period starts right after it."""
    from django.db.models import Q

    from .production_coverage import merge, subtract

    if edge is None or period[0] <= edge + ONE_DAY:
        return []
    window = (edge + ONE_DAY, period[0] - ONE_DAY)
    spans = (
        cycle_rows(cycle)
        .filter(period_start__lte=window[1], period_end__gte=window[0])
        .exclude(Q(period_start__lte=period[1], period_end__gte=period[0]))
        .values_list("period_start", "period_end")
        .distinct()
    )
    return merge(subtract(window, list(spans)))


@dataclass
class Pick:
    """The period a run works on: `explicit` when the caller chose it; `gap` the unpaid days it leaves (allowed)."""

    start: date
    end: date
    explicit: bool
    pointer: Range
    gap: list[Range]

    @property
    def period(self) -> Range:
        return self.start, self.end


def pick_period(
    ps,
    cycle: str,
    requested: Range | None = None,
    *,
    allow_gap: bool = False,
    today: date | None = None,
    branch_id: int | None = None,
) -> Pick:
    """The period to generate: `requested` (one of the cycle's periods) or the pointer. A pick after the pointer that would
    leave days after the frontier unpaid is refused with those days (ScheduleRefused, 409) unless `allow_gap`. Raises
    ValueError for a requested range that is not one of the cycle's periods, InvalidPeriodConfig for an incomplete rule."""
    today = today or _ist_today()
    schedule = schedule_of(ps, cycle)
    edge = frontier(cycle)
    pointer = next_period(ps, cycle, today, branch_id, schedule, edge)
    if requested is None:
        return Pick(pointer[0], pointer[1], False, pointer, [])
    start, end = requested
    if not schedule.is_period(start, end):
        raise ValueError(not_a_period_message(schedule, start, end))
    gaps = gap_days(cycle, schedule, requested, edge)
    if gaps and not allow_gap:
        from .production_coverage import fmt_ranges, ranges_json

        first = schedule.period_of(gaps[0][0])
        label = CYCLE_LABELS[cycle]
        raise ScheduleRefused(
            f"Generate {fmt_range(*first)} first: {fmt_ranges(gaps)} would be left unpaid between the last finalized "
            f"{label} day ({fmt_day(edge)}) and {fmt_range(start, end)}. To leave those days out on purpose, generate "
            'again with "Allow a gap" ticked.',
            409,
            {
                "code": "gap",
                "gapDays": ranges_json(gaps),
                "generateFirst": {"periodStart": first[0].isoformat(), "periodEnd": first[1].isoformat()},
            },
        )
    return Pick(start, end, True, pointer, gaps)


@dataclass
class ReplaceRule:
    """Drafts are always regenerable (owner 2026-12-03): the DRAFT payslips of THIS cycle after the frontier that share
    days with the period and are NOT periods of the cycle's schedule any more (an earlier rule's periods, left by a change
    of the period rule) are replaced without the "replace drafts" tick. A draft of another cycle (the worker moved) and a
    draft that is still one of the schedule's periods (it only reaches the period through catch-up days) still need the
    tick. One per run: the frontier and the schedule are read once."""

    cycle: str
    edge: date | None
    schedule: Schedule | None

    def auto(self, plan) -> bool:
        drafts = getattr(plan, "drafts", None) or []
        if not drafts or self.schedule is None:
            return False
        return all(self._replaceable(d) for d in drafts)

    def _replaceable(self, d) -> bool:
        from .production_cycles import CONSOLIDATED

        # Weekly source of truth (owner 2026-12-04): the old per-cycle BiWeekly / Monthly drafts are replaced by the week
        # without the tick (they can never be finalized or paid any more: switch-over decision (e))
        if self.cycle == WEEKLY and d.cycle in CONSOLIDATED:
            return True
        return (
            d.cycle == self.cycle
            and (self.edge is None or d.period_start > self.edge)
            and not self.schedule.is_period(d.period_start, d.period_end)
        )


def replace_rule(cycle: str) -> ReplaceRule:
    """The cycle's ReplaceRule, on the company schedule."""
    from .models import PayrollSettings

    try:
        schedule = schedule_of(PayrollSettings.get(), cycle)
    except InvalidPeriodConfig:
        schedule = None
    return ReplaceRule(cycle, frontier(cycle), schedule)


# ─────────────────────────────────────────────────────────────────────────────
#  Payroll Done guard (called by production_period_workflow.finalize_blockers)
# ─────────────────────────────────────────────────────────────────────────────


def finalize_problems(cycle: str, start: date, end: date, ps=None) -> list[str]:
    """Why Payroll Done (or Confirm) must refuse this period on schedule grounds: it overlaps another finalized period of
    the cycle, or it is not a period of the cycle's schedule. Empty: nothing in the way."""
    from .models import PayrollSettings, ProductionPeriodClose

    out = []
    label = CYCLE_LABELS.get(cycle, cycle)
    overlapping = (
        ProductionPeriodClose.objects.filter(cycle=cycle, period_start__lte=end, period_end__gte=start)
        .exclude(period_start=start, period_end=end)
        .order_by("period_start")
        .first()
    )
    if overlapping is not None:
        out.append(
            f"{label} {fmt_range(start, end)} overlaps {fmt_range(overlapping.period_start, overlapping.period_end)}, "
            "which is already finalized: a day can be finalized once only. Generate the period the schedule offers after "
            "it (Settings -> Production Payroll -> Reset realigns the schedule after the last finalized period)."
        )
    try:
        schedule = schedule_of(ps or PayrollSettings.get(), cycle)
        on_schedule = schedule.is_period(start, end)
    except InvalidPeriodConfig as exc:
        return [*out, str(exc)]
    if not on_schedule:
        held = schedule.period_of(start)
        out.append(
            f"{label} {fmt_range(start, end)} is not a period of the {label} schedule any more (the period rule was "
            f"changed): the schedule's period holding {fmt_day(start)} is {fmt_range(*held)}. Generate that one instead."
        )
    return out


# ─────────────────────────────────────────────────────────────────────────────
#  New joiners: judged by the days a row pays
# ─────────────────────────────────────────────────────────────────────────────


def paid_days_of(payroll) -> list[Range]:
    from .production_coverage import parse_ranges

    return parse_ranges(payroll.paid_ranges) or [(payroll.period_start, payroll.period_end)]


def joined_within(emp, ranges) -> date | None:
    """The join date when it falls on a day of `ranges` (the days a payroll pays), else None."""
    from .compensation_shared import parse_join_date

    joined = parse_join_date(getattr(emp, "join_date", None))
    if joined is None:
        return None
    return joined if any(a <= joined <= b for a, b in ranges) else None


def settle_new_joiner(payroll, emp) -> None:
    """After production_period_workflow.park_if_needed: a row parked as a NEW JOINER whose worker joined outside the days
    the row pays (before them: a period cut after a schedule change, a part period) is not a new joiner of it and is put
    back in the main payroll. Only the two flags are written (an UPDATE), never a figure."""
    from .models import Payroll

    if not payroll.new_joiner_parked or (payroll.parked_reason or "") != Payroll.PARKED_NEW_JOINER:
        return
    if joined_within(emp, paid_days_of(payroll)) is not None:
        return
    Payroll.objects.filter(pk=payroll.pk).update(new_joiner_parked=False, parked_reason="")
    payroll.new_joiner_parked, payroll.parked_reason = False, ""
