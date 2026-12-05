"""
Production payroll period boundary math (Settings → Payroll → Production).

Replaces the old hardcoded `_get_biweekly_range()` (1st-15th / 16th-end of
month, always) with two independently configurable axes on PayrollSettings:

  prod_period_frequency  -how often periods repeat: weekly / 2weeks / 3weeks / monthly
  prod_period_style      -how boundaries are anchored:
                            calendar_month   -resets on the 1st of each
                                              month; the LAST slice of the
                                              month absorbs any remainder
                                              shorter than a full slice
                                              (generalizes the old 1st-15th/
                                              16th-end split -see note below
                                              on the 1-day shift this causes
                                              for the 2-week case).
                            weekday_anchored -chains N complete 7-day weeks
                                              (Mon-Sat or Sun-Sat) forward
                                              from a stored anchor date,
                                              ignoring month boundaries
                                              entirely. Not valid with
                                              "monthly" frequency.
                            custom_recurring -chains a fixed day-length
                                              forward from a stored anchor
                                              date, ignoring month
                                              boundaries. Frequency is
                                              irrelevant here; prod_period_
                                              custom_days is the source of
                                              truth for the length.

Note on the 2-week calendar-anchored case: this generalized slicer produces
1st-14th / 15th-end, one day earlier than the old hardcoded 1st-15th /
16th-end split. This was a deliberate, confirmed choice (see the
"Configurable Production Payroll Periods" plan) to keep the boundary math
uniform across Weekly/2-Weeks/3-Weeks rather than special-casing 14 days.
"""

from .clock import ist_today
import calendar
from datetime import date as date_type, timedelta
from .production_cycles import CycleConfig
from . import production_schedule as schedule
# Raised when the PayrollSettings period configuration is incomplete or invalid (defined with the schedule, 2026-12-03).
from .production_schedule import InvalidPeriodConfig

_FREQ_DAYS = {"weekly": 7, "2weeks": 14, "3weeks": 21}  # "monthly" has no fixed length
_WEEKDAY_ANCHOR_PY = {"mon_sat": 0, "sun_sat": 6}  # date.weekday(): Mon=0 ... Sun=6


def resolve_production_period(ref_date: date_type, ps) -> tuple[date_type, date_type]:
    """
    Return the (period_start, period_end) -both inclusive- that `ref_date`
    falls into, under the currently configured production period rules.
    Used both at generation time (resolve the period containing the day
    after the last-generated period's end) and to preview "what period is
    ref_date in" for the Settings UI.
    """
    style = ps.prod_period_style
    if style == ps.PERIOD_STYLE_CALENDAR_MONTH:
        return _calendar_month_period(ref_date, ps.prod_period_frequency)
    if style == ps.PERIOD_STYLE_WEEKDAY_ANCHORED:
        if ps.prod_period_anchor_date is None:
            raise InvalidPeriodConfig("Anchor Date is required for Weekday Anchored style.")
        if ps.prod_period_frequency == ps.PERIOD_FREQ_MONTHLY:
            raise InvalidPeriodConfig("Monthly frequency is not valid with Weekday Anchored style.")
        weeks = {"weekly": 1, "2weeks": 2, "3weeks": 3}[ps.prod_period_frequency]
        anchor_weekday = _WEEKDAY_ANCHOR_PY[ps.prod_period_weekday_anchor or ps.WEEKDAY_ANCHOR_MON_SAT]
        # Normalize the stored anchor back to the configured start weekday,
        # so HR can save any date and it still snaps to the right day.
        delta = (ps.prod_period_anchor_date.weekday() - anchor_weekday) % 7
        normalized_anchor = ps.prod_period_anchor_date - timedelta(days=delta)
        return _rolling_period(ref_date, normalized_anchor, weeks * 7)
    if style == ps.PERIOD_STYLE_CUSTOM_RECURRING:
        if ps.prod_period_anchor_date is None or not ps.prod_period_custom_days or ps.prod_period_custom_days <= 0:
            raise InvalidPeriodConfig("Anchor Date and Custom Days are required for Custom Recurring style.")
        return _rolling_period(ref_date, ps.prod_period_anchor_date, ps.prod_period_custom_days)
    raise InvalidPeriodConfig(f"Unknown prod_period_style: {style!r}")


def _rolling_period(ref_date: date_type, anchor: date_type, period_days: int) -> tuple[date_type, date_type]:
    """
    Chain fixed-length periods forward/backward from `anchor`, ignoring
    month boundaries entirely. Python's floor division on a negative
    numerator rounds toward -inf, so this is correct for a ref_date before
    the anchor too (periods extend symmetrically in both directions).
    """
    days_since_anchor = (ref_date - anchor).days
    period_index = days_since_anchor // period_days
    period_start = anchor + timedelta(days=period_index * period_days)
    return period_start, period_start + timedelta(days=period_days - 1)


def _calendar_month_period(ref_date: date_type, freq: str) -> tuple[date_type, date_type]:
    year, month = ref_date.year, ref_date.month
    month_start = date_type(year, month, 1)
    month_end = date_type(year, month, calendar.monthrange(year, month)[1])
    if freq == "monthly":
        return month_start, month_end
    slice_days = _FREQ_DAYS[freq]
    cur_start = month_start
    while cur_start <= month_end:
        cur_end = min(cur_start + timedelta(days=slice_days - 1), month_end)
        remaining_after = (month_end - cur_end).days
        if 0 < remaining_after < slice_days:
            # Not enough days left in the month for another full slice ->
            # this slice absorbs the remainder.
            cur_end = month_end
        if cur_start <= ref_date <= cur_end:
            return cur_start, cur_end
        cur_start = cur_end + timedelta(days=1)
    return month_start, month_end  # unreachable in practice


def get_last_generated_period_end():
    """Latest period_end across all period-based (new-style) Payroll rows,
    regardless of employee -periods are a company-wide schedule, not
    per-employee. None if no period-based row has ever been generated."""
    from django.db.models import Max
    from .models import Payroll
    return Payroll.objects.filter(
        salary_mode="shift", period_start__isnull=False
    ).aggregate(Max("period_end"))["period_end__max"]


def get_next_production_period(ps) -> tuple[date_type, date_type]:
    """
    The next period that should be generated: the one immediately following
    the last-generated period, or (on first-ever run) whichever period
    contains today. Because all three boundary functions tile without gaps,
    `last_end + 1 day` always lands exactly on the next period's start -this
    self-heals if Settings are changed mid-stream, since the next call just
    resolves whichever period the (possibly new) rule assigns to that date.

    On first-ever run the reference is always today -even for weekday_
    anchored/custom_recurring, where the anchor date only fixes the phase
    (which weekday periods start on / where the block-length count begins),
    not the literal first period to generate. Using the anchor date itself
    as the reference would resolve to the anchor's own period, which for an
    anchor set far in the past would silently generate payroll for a period
    years ago instead of the current one.
    """
    last_end = get_last_generated_period_end()
    candidate_ref = last_end + timedelta(days=1) if last_end is not None else ist_today()
    return resolve_production_period(candidate_ref, ps)


# ─────────────────────────────────────────────────────────────────────────────
#  Pay cycles: Weekly / BiWeekly / Monthly (4 weeks) -see production_cycles.py and production_schedule.py
# ─────────────────────────────────────────────────────────────────────────────
#
# Each cycle is a run of whole weeks (1, 2 or 4) counted forward and backward from an anchor: the configured "first period
# start" on the cycle's start weekday (any of the seven: a Wednesday week runs Wednesday to Tuesday). Months play no part.
# A Weekly cycle needs no date at all; BiWeekly and Monthly must be told which week a block begins on.
#
# Since 2026-12-03 a cycle's rule has a HISTORY (production_schedule.py): a rule changed after a period was finalized
# applies from the day after the last finalized day only, with one longer changeover period, so the periods already
# finalized or paid never move. Every helper below reads that schedule, so every caller follows it.
#
# Weekly source of truth (owner 2026-12-04, production_consolidation.py): payroll is generated on the WEEKLY schedule only;
# a BiWeekly / Monthly "period" is now its consolidated WINDOW (2 / 4 weekly periods from the category's first week), so
# resolve_cycle_period / is_cycle_period / next_cycle_period / recent_cycle_periods answer windows for them, and every
# reader (the shift register, the salary reports, Missed Payroll) shows the same dates as the BiWeekly / Monthly page. The
# old per-cycle grid (production_schedule.schedule_of for biweekly / monthly) only describes the history rows.


def _consolidated(cycle: str) -> bool:
    from .production_cycles import CONSOLIDATED

    return cycle in CONSOLIDATED


def cycle_anchor(cfg: CycleConfig) -> date_type:
    """The date a cycle's periods are counted from (under its live rule), on the cycle's start weekday."""
    return schedule.anchor_of(cfg.cycle, cfg.week_start, cfg.anchor_date)


def cycle_schedule(ps, cycle: str) -> "schedule.Schedule":
    """Every period of the cycle over time (its rule history, else the live rule)."""
    return schedule.schedule_of(ps, cycle)


def resolve_cycle_period(ref_date: date_type, ps, cycle: str) -> tuple[date_type, date_type]:
    """The (start, end) -both inclusive- of the `cycle` period that `ref_date` falls in (a BiWeekly / Monthly window since
    2026-12-04)."""
    if _consolidated(cycle):
        from .production_consolidation import grid_for

        return grid_for(ps, cycle).window_of(ref_date)
    return schedule.schedule_of(ps, cycle).period_of(ref_date)


def is_cycle_period(period_start: date_type, period_end: date_type, ps, cycle: str) -> bool:
    """Whether (start, end) is exactly one of the cycle's periods (under the rule in force on its first day); for BiWeekly /
    Monthly one of its windows."""
    if _consolidated(cycle):
        from .production_consolidation import grid_for

        return grid_for(ps, cycle).is_window(period_start, period_end)
    return schedule.schedule_of(ps, cycle).is_period(period_start, period_end)


def period_ended(period_end: date_type, today: date_type | None = None) -> bool:
    """A period has ended -and can be generated- only from the day AFTER its last day (owner 2026-11-16): on the last day
    itself a night shift that started that evening, and the punches of that day, are not complete yet."""
    return period_end < (today or ist_today())


def _cycle_rows(cycle: str, branch_id: int | None = None):
    rows = schedule.cycle_rows(cycle)
    if branch_id is not None:
        rows = rows.filter(employee__branch_id=branch_id)
    return rows


def last_generated_cycle_end(cycle: str, branch_id: int | None = None):
    """The latest period_end among the payroll already generated for this cycle (never a Missed Payroll row), or None."""
    from django.db.models import Max

    return _cycle_rows(cycle, branch_id).aggregate(Max("period_end"))["period_end__max"]


def last_generated_cycle_period(cycle: str, branch_id: int | None = None) -> tuple[date_type, date_type] | None:
    """(start, end) of the latest period generated on this cycle (by its last day), or None."""
    return _cycle_rows(cycle, branch_id).order_by("-period_end", "-period_start").values_list(
        "period_start", "period_end"
    ).first()


def next_cycle_period(
    ps, cycle: str, today: date_type | None = None, branch_id: int | None = None
) -> tuple[date_type, date_type]:
    """The period a cycle has to be worked on next (production_schedule.next_period, 2026-12-03):

    * the period holding the day after the cycle's FRONTIER (its last finalized or paid day), stepping past any finalized
      period: never one ending on or before the frontier, so it never overlaps what is finalized or paid;
    * with nothing finalized or paid yet, the period holding the first day generated on the cycle (a draft is due until
      HR presses Payroll Done on it);
    * on the very first run, the most recent period that has already ended (a period can be generated only from the day
      after its last day), and for BiWeekly / Monthly never a period before the first period start.
    A Missed Payroll row never moves it. A login scoped to a branch counts only its branch's drafts (the frontier is
    company-wide: Payroll Done and Mark as Paid are). BiWeekly / Monthly (2026-12-04): the window due next."""
    if _consolidated(cycle):
        from .production_consolidation import next_window

        return next_window(ps, cycle, today or ist_today())
    return schedule.next_period(ps, cycle, today or ist_today(), branch_id)


def recent_cycle_periods(
    ps, cycle: str, today: date_type | None = None, back: int = 8, branch_id: int | None = None
) -> list[tuple[date_type, date_type]]:
    """The periods worth picking from, newest first: the next one to generate, every period after it up to the one
    holding today (at most 12), and `back` - 1 periods before it. Walks the real periods, so a changeover period of a
    different length is listed as it is."""
    today = today or ist_today()
    if _consolidated(cycle):
        from .production_consolidation import recent_windows

        return recent_windows(ps, cycle, today, back=back)
    sched = schedule.schedule_of(ps, cycle)
    first = schedule.next_period(ps, cycle, today, branch_id, sched)
    later = []
    period = first
    for _ in range(12):
        period = sched.after(period)
        if period[0] > today:
            break
        later.append(period)
    earlier = []
    period = first
    for _ in range(max(0, back - 1)):
        period = sched.before(period)
        earlier.append(period)
    return [*reversed(later), first, *earlier]
