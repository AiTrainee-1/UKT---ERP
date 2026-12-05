"""
Production Payroll, WEEKLY SOURCE OF TRUTH (owner 2026-12-04): the BiWeekly and Monthly pages CONSOLIDATE the weekly payroll.

The company pays production workers from weekly payroll sheets (a week per unit: daily shifts x rate per shift = amount).
So since 2026-12-04:

    Weekly page     the ONLY place payroll is generated: every week, for EVERY active production worker whatever their
                    category (production_payroll_views.run_cycle_period, cycle "weekly"). Each row is stamped with the
                    worker's category at generation (Payroll.pay_category: weekly / biweekly / monthly / unassigned;
                    regenerating a draft re-stamps it, a finalized week keeps it). Generate -> Finalize (locks the week for
                    every category) -> Mark as Paid (pays the rows stamped Weekly only, production_period_workflow).
    category        Employee.production_pay_cycle: only WHEN a worker is paid and on WHICH page (statement, bank file).
    window          BiWeekly = 2, Monthly = 4 consecutive weekly periods, counted from the category's FIRST WEEK (a weekly
                    period start, set once in Settings -> Production Payroll -> BiWeekly / Monthly, prod_cycles[c]
                    ["firstWeek"]; until saved, the first weekly period starting on or after the old first period start).
                    Monthly = 13 windows a year. Windows are walked on the weekly schedule (production_schedule, its rule
                    history included), so a changed week start moves them with the weeks.
    finalized       a window finalized on its page is a ProductionPeriodClose(cycle = category, the window's dates,
                    snapshot["consolidated"] = True); its dates never move. A window never reaches into a finalized one:
                    the grid window is cut at the nearest finalized window on either side (only after a first-week change).
    rows            a window's payroll = the weekly rows (pay_cycle "weekly") stamped with the category whose week lies
                    inside the window, active workers. Per worker: each week's figures (shifts, gross, PF, ESI, TDS,
                    advance, late, others, deductions, net) and their sums; the window's sums = the sum of the weeks (the
                    same weekly rules for everyone: late rules, PF / ESI x4, advances, owner decision (c)).
    Finalize        only once EVERY week of the window is finalized on the Weekly page (refused naming the weeks); held
                    workers' rows are flagged on hold then (paid later through Missed Payroll, never here).
    Mark as Paid    ONE ProductionPaymentBatch(cycle = category, the window) of all the weekly rows it pays (OneToOne: a
                    row is in one batch only, so no row is ever paid twice); the bank file pays each worker the SUM of
                    their weekly nets in the batch (production_payment_batches.bank_check).
    Unlock          a finalized, unpaid window goes back to open (a reason; Payroll Done's rights). While a window is
                    finalized none of its weeks can be unlocked on the Weekly page.
    Hold            a held worker (StaffPayrollStanding, until Unhold) is never paid by a window: held rows and workers
                    held by their standing are left out and listed as held.
    moves           a worker who changes category mid-window keeps each week with the category it was stamped with: that
                    category's page pays it, never two pages (a row is in one batch only).

Switch-over (owner decision (e)): old per-cycle BiWeekly / Monthly rows (pay_cycle biweekly / monthly) stay history: the
finalized / paid ones keep their reports and slips (production_period_workflow serves them); their DRAFT rows are replaced
when the worker's next week is generated (production_coverage.plan_period, production_schedule.ReplaceRule) and their
unpaid days are paid there as catch-up days. Coverage keeps the never-paid-twice rule (production_coverage.FinalRule).

Everything above the database line is pure. Every write takes the payroll run slot and needs a whole-company login.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal

from django.db import IntegrityError, transaction
from django.db.models import Max, Min, Q
from django.utils import timezone

from . import production_schedule as schedule
from .production_coverage import fmt_day, fmt_range
from .production_cycles import (
    CONSOLIDATED,
    CYCLE_LABELS,
    MONTHLY,
    WEEKLY,
    cycle_config,
    normalize_cycle,
)
from .production_schedule import InvalidPeriodConfig

ONE_DAY = timedelta(days=1)
Range = tuple[date, date]
WINDOW_WEEKS: dict[str, int] = {"biweekly": 2, MONTHLY: 4}
# the most weekly periods a walk from the first week takes (about 40 years of weeks): every loop ends
WALK_MAX = 2100

STATES = ("open", "ready", "finalized", "paid")
STATE_LABELS = {
    "open": "Waiting for weeks",
    "ready": "Ready to finalize",
    "finalized": "Finalized",
    "paid": "Paid",
}


class ConsolidationRefused(Exception):
    """An action on a window that cannot be done now (answered with this plain message and `status`)."""

    def __init__(self, message: str, status: int = 409, details: dict | None = None):
        super().__init__(message)
        self.status = status
        self.details = details or {}


def label_of(category: str) -> str:
    return CYCLE_LABELS.get(category, category)


def window_label(category: str, window: Range) -> str:
    """'BiWeekly 26 Nov – 9 Dec 2026'."""
    return f"{label_of(category)} {fmt_range(*window)}"


# ─────────────────────────────────────────────────────────────────────────────
#  The first week (Settings) and the windows (pure)
# ─────────────────────────────────────────────────────────────────────────────


def week_schedule(ps) -> schedule.Schedule:
    """The weekly periods over time (the Weekly rule history): the grid every window is made of."""
    return schedule.schedule_of(ps, WEEKLY)


def _stored(ps, category: str) -> dict:
    raw = getattr(ps, "prod_cycles", None)
    entry = raw.get(category) if isinstance(raw, dict) else None
    return entry if isinstance(entry, dict) else {}


def saved_first_week(ps, category: str) -> date | None:
    return schedule.as_day(_stored(ps, category).get("firstWeek"))


def derived_first_week(ps, category: str, weeks: schedule.Schedule | None = None) -> date | None:
    """The first weekly period starting on or after the category's OLD first period start (Settings before 2026-12-04):
    what the windows are counted from until HR saves a first week. None when the old start was never set."""
    cfg = cycle_config(ps, category)
    if cfg.anchor_date is None:
        return None
    old = schedule.anchor_of(category, cfg.week_start, cfg.anchor_date)
    weeks = weeks or week_schedule(ps)
    held = weeks.period_of(old)
    return old if held[0] == old else held[1] + ONE_DAY


def first_week(ps, category: str, weeks: schedule.Schedule | None = None) -> tuple[date | None, bool]:
    """(the first week the category's windows are counted from, whether HR saved it) - derived when not saved."""
    saved = saved_first_week(ps, category)
    if saved is not None:
        return saved, True
    return derived_first_week(ps, category, weeks), False


def first_week_json(ps, category: str) -> dict:
    """The Settings answer of a category's first week: {firstWeek, firstWeekSaved, firstWeekProblem, windowWeeks}."""
    try:
        day, saved = first_week(ps, category)
    except InvalidPeriodConfig as exc:
        return {"firstWeek": None, "firstWeekSaved": False, "firstWeekProblem": str(exc), "windowWeeks": None}
    problem = None
    if day is None:
        problem = (
            f"Set the first week of {label_of(category)} in Settings -> Production Payroll -> {label_of(category)}."
        )
    return {
        "firstWeek": day.isoformat() if day else None,
        "firstWeekSaved": saved,
        "firstWeekProblem": problem,
        "windowWeeks": WINDOW_WEEKS.get(category),
    }


class Windows:
    """Every consolidated window of one category: `size` weekly periods counted from the first week, on the weekly
    schedule, never overlapping a finalized window (`closed`). Pure."""

    def __init__(self, category: str, weeks: schedule.Schedule, anchor: date, closed=()):
        self.category = category
        self.size = WINDOW_WEEKS[category]
        self.weeks = weeks
        self.anchor = weeks.period_of(anchor)
        self.closed = sorted(set(closed))

    # weeks
    def _step(self, week: Range, count: int) -> Range:
        """The weekly period `count` periods after (negative: before) `week`."""
        for _ in range(abs(count)):
            week = self.weeks.after(week) if count > 0 else self.weeks.before(week)
        return week

    def _index(self, week: Range) -> int:
        """How many weekly periods `week` is after the first week (negative: before)."""
        if week[0] == self.anchor[0]:
            return 0
        rule_count = len(self.weeks.rules)
        if rule_count == 1 and self.weeks.rules[0].start is None:
            return (week[0] - self.anchor[0]).days // 7  # one plain rule: seven-day weeks
        step, period = 0, self.anchor
        forward = week[0] > self.anchor[0]
        while period[0] != week[0]:
            period = self.weeks.after(period) if forward else self.weeks.before(period)
            step += 1 if forward else -1
            if abs(step) > WALK_MAX or (forward and period[0] > week[0]) or (not forward and period[0] < week[0]):
                raise InvalidPeriodConfig(f"{fmt_day(week[0])} is too far from the first week to place in a window.")
        return step

    def grid(self, day: date) -> Range:
        """The window of the plain grid (first week + size x n weekly periods) that holds `day`."""
        week = self.weeks.period_of(day)
        index = self._index(week)
        first = self._step(week, (index // self.size) * self.size - index)
        last = self._step(first, self.size - 1)
        return first[0], last[1]

    def window_of(self, day: date) -> Range:
        """The (start, end) of the category's window holding `day`: a finalized window's own dates, else the grid window cut
        so that it never reaches into a finalized window on either side."""
        for start, end in self.closed:
            if start <= day <= end:
                return start, end
        start, end = self.grid(day)
        left = max((c[1] for c in self.closed if c[1] < day), default=None)
        right = min((c[0] for c in self.closed if c[0] > day), default=None)
        if left is not None and start <= left:
            start = left + ONE_DAY
        if right is not None and end >= right:
            end = right - ONE_DAY
        return start, end

    def is_window(self, start: date, end: date) -> bool:
        return start <= end and self.window_of(start) == (start, end)

    def after(self, window: Range) -> Range:
        return self.window_of(window[1] + ONE_DAY)

    def before(self, window: Range) -> Range:
        return self.window_of(window[0] - ONE_DAY)

    def between(self, first: date, last: date) -> list[Range]:
        """Every window that touches [first, last], oldest first."""
        out, window = [], self.window_of(first)
        while window[0] <= last and len(out) < 400:
            out.append(window)
            window = self.after(window)
        return out

    def weeks_in(self, window: Range) -> list[Range]:
        """The weekly periods of a window, oldest first."""
        out, week = [], self.weeks.period_of(window[0])
        while week[0] <= window[1] and len(out) < 60:
            out.append(week)
            week = self.weeks.after(week)
        return out


def anchor_problem(weeks: schedule.Schedule, category: str, day: date, frontier: date | None) -> str | None:
    """Why `day` cannot be the category's first week (None: it can): it must be the first day of a weekly period, and
    after the last finalized window (windows up to it never move)."""
    label = label_of(category)
    held = weeks.period_of(day)
    if held[0] != day:
        after = weeks.after(held)
        return (
            f"{label} first week {fmt_day(day)} is not the first day of a weekly period: the weekly period holding it is "
            f"{fmt_range(*held)} (the next one starts {fmt_day(after[0])}). Windows are made of whole weeks."
        )
    if frontier is not None and day <= frontier:
        return (
            f"{label} windows up to {fmt_day(frontier)} are finalized and never move: choose a weekly period starting "
            f"after {fmt_day(frontier)}."
        )
    return None


# ─────────────────────────────────────────────────────────────────────────────
#  The database: finalized windows, the window object, weeks' states
# ─────────────────────────────────────────────────────────────────────────────


def _closes(category: str):
    from .models import ProductionPeriodClose

    return ProductionPeriodClose.objects.filter(cycle=category, snapshot__consolidated=True)


def closed_windows(category: str) -> list[Range]:
    return sorted(_closes(category).values_list("period_start", "period_end"))


def frontier(category: str) -> date | None:
    """The last day of the category's last finalized window (None: none finalized yet)."""
    return _closes(category).aggregate(m=Max("period_end"))["m"]


def closed_window_holding(category: str, start: date, end: date) -> Range | None:
    """A finalized window of the category holding all of [start, end] (a week), or None."""
    found = (
        _closes(category)
        .filter(period_start__lte=start, period_end__gte=end)
        .values_list("period_start", "period_end")
        .first()
    )
    return tuple(found) if found else None


def window_close(category: str, window: Range):
    return _closes(category).filter(period_start=window[0], period_end=window[1]).first()


def grid_for(ps, category: str) -> Windows:
    """The category's windows on the weekly schedule WITHOUT the finalized windows' cut (pure, no query): what the shift
    register, the reports and production_period.resolve_cycle_period read. It differs from windows_for() only after the
    first week was changed past a finalized window. Raises InvalidPeriodConfig without a first week."""
    weeks = week_schedule(ps)
    anchor, _saved = first_week(ps, category, weeks)
    if anchor is None:
        raise InvalidPeriodConfig(
            f"Set the first week of {label_of(category)} in Settings -> Production Payroll -> {label_of(category)}."
        )
    return Windows(category, weeks, anchor)


def windows_for(ps, category: str) -> Windows:
    """The category's windows on the company's weekly schedule. Raises InvalidPeriodConfig without a first week."""
    weeks = week_schedule(ps)
    anchor, _saved = first_week(ps, category, weeks)
    if anchor is None:
        raise InvalidPeriodConfig(
            f"Set the first week of {label_of(category)} in Settings -> Production Payroll -> {label_of(category)}."
        )
    return Windows(category, weeks, anchor, closed_windows(category))


def week_states(weeks: list[Range]) -> dict[Range, dict]:
    """{week: {"state", "finalized", "paid", "generated"}} from the WEEKLY page (its closes and rows), two queries."""
    from django.db.models import Count

    from .models import Payroll, ProductionPeriodClose

    if not weeks:
        return {}
    first, last = min(w[0] for w in weeks), max(w[1] for w in weeks)
    closes = {
        (c.period_start, c.period_end): c
        for c in ProductionPeriodClose.objects.filter(cycle=WEEKLY, period_start__gte=first, period_end__lte=last)
    }
    counted = {
        (a, b): n
        for a, b, n in Payroll.objects.filter(
            salary_mode=Payroll.SALARY_MODE_SHIFT, pay_cycle=WEEKLY, period_start__gte=first, period_end__lte=last
        )
        .values("period_start", "period_end")
        .annotate(n=Count("id"))
        .values_list("period_start", "period_end", "n")
    }
    out = {}
    for week in weeks:
        close = closes.get(week)
        generated = counted.get(week, 0)
        if close is not None:
            state = "paid" if close.paid_at else "finalized"
        else:
            state = "generated" if generated else "not_generated"
        out[week] = {
            "state": state,
            "finalized": close is not None,
            "weeklyPaid": bool(close is not None and close.paid_at),
            "generated": generated,
        }
    return out


def week_json(week: Range, info: dict, today: date | None = None) -> dict:
    from .production_period_workflow import STATE_LABELS as WEEK_LABELS

    return {
        "periodStart": week[0].isoformat(),
        "periodEnd": week[1].isoformat(),
        "label": fmt_range(*week),
        "state": info["state"],
        "stateLabel": WEEK_LABELS.get(info["state"], info["state"]),
        "finalized": info["finalized"],
        # the Weekly page's own Mark as Paid (of its Weekly-category rows) is done
        "weeklyPaid": info["weeklyPaid"],
        "rows": info["generated"],
        "ended": (week[1] < today) if today else None,
    }


def window_state(close, weeks_info: list[dict]) -> str:
    if close is not None:
        return "paid" if close.paid_at else "finalized"
    return "ready" if weeks_info and all(w["finalized"] for w in weeks_info) else "open"


def _today() -> date:
    # read through production_period so a test that freezes production_period.ist_today freezes this too
    from . import production_period

    return production_period.ist_today()


def next_window(ps, category: str, today: date | None = None, wins: Windows | None = None) -> Range:
    """The window due next: the one after the last finalized window; with none finalized, the one holding the first week
    stamped with the category; on the very first use, the latest window that has ended (as the old per-cycle pointer)."""
    from .models import Payroll

    wins = wins or windows_for(ps, category)
    edge = frontier(category)
    if edge is not None:
        return wins.window_of(edge + ONE_DAY)
    first = (
        Payroll.objects.filter(
            salary_mode=Payroll.SALARY_MODE_SHIFT, pay_cycle=WEEKLY, pay_category=category, period_start__isnull=False
        )
        .aggregate(m=Min("period_start"))
        .get("m")
    )
    if first is not None:
        return wins.window_of(first)
    today = today or _today()
    current = wins.window_of(today)
    return current if current[1] < today else wins.before(current)


def recent_windows(ps, category: str, today: date | None = None, back: int = 6) -> list[Range]:
    """The windows worth picking from, newest first: the next one due, every one after it up to the one holding today (at
    most 12) and `back` - 1 before it."""
    today = today or _today()
    wins = windows_for(ps, category)
    first = next_window(ps, category, today, wins)
    later, window = [], first
    for _ in range(12):
        window = wins.after(window)
        if window[0] > today:
            break
        later.append(window)
    earlier, window = [], first
    for _ in range(max(0, back - 1)):
        window = wins.before(window)
        earlier.append(window)
    return [*reversed(later), first, *earlier]


# ─────────────────────────────────────────────────────────────────────────────
#  A window's rows and its workers
# ─────────────────────────────────────────────────────────────────────────────


def window_rows(category: str, window: Range, *, active_only: bool = True):
    """The weekly payroll rows stamped with `category` inside the window (any list: held / parked / Missed included)."""
    from .models import Payroll
    from .production_period_workflow import category_q

    rows = Payroll.objects.filter(
        salary_mode=Payroll.SALARY_MODE_SHIFT,
        pay_cycle=WEEKLY,
        period_start__gte=window[0],
        period_end__lte=window[1],
    ).filter(category_q(category))
    if active_only:
        rows = rows.filter(employee__status="active")
    return rows


def held_by_standing(employee_ids, window: Range) -> set[int]:
    """Workers whose hold (until Unhold, StaffPayrollStanding) covers the window."""
    from .production_period_workflow import held_in_period, standing_map

    return {i for i, st in standing_map(employee_ids).items() if held_in_period(st, window[0], window[1])}


def payable_rows(category: str, window: Range):
    """What the window's Mark as Paid pays: its rows in the regular payroll (not held, not parked, not a Missed Payroll row,
    not released), not paid, in no batch, of a worker not held by their standing."""
    from .models import Payroll
    from .production_period_workflow import MAIN_Q

    rows = (
        window_rows(category, window)
        .filter(MAIN_Q)
        .exclude(payment_status=Payroll.PAYMENT_PAID)
        .filter(production_batch_row__isnull=True)
    )
    held = held_by_standing(set(rows.values_list("employee_id", flat=True)), window)
    return rows.exclude(employee_id__in=held) if held else rows


def _num(value) -> float:
    return float(value or 0)


ROW_STATUS_LABELS = {
    "in_payroll": "In payroll",
    "paid": "Paid",
    "held": "On hold",
    "new_joiner": "Waiting in New Joiners (Weekly page)",
    "missed_payroll": "On Missed Payroll",
    "released": "Paid separately",
    "inactive": "Inactive worker",
    "other_category": "Stamped with another category",
    "missing": "Not generated for this worker yet",
    "not_in_week": "Not in this finalized week (see its Skipped list on the Weekly page)",
    "covered": "Already paid by an earlier payroll",
    "before_join": "Before the join date",
}


def _row_status(p, standing_held: bool) -> str:
    from .models import Payroll

    if p.source == Payroll.SOURCE_MISSED_PAYROLL:
        return "missed_payroll"
    if p.payment_status == Payroll.PAYMENT_PAID:
        return "paid"
    if (p.employee.status or "active").lower() != "active":
        return "inactive"
    if p.on_hold or standing_held:
        return "held"
    if p.new_joiner_parked:
        return "new_joiner"
    if p.released_from:
        return "released"
    return "in_payroll"


SUM_KEYS = (
    "days",
    "shifts",
    "gross",
    # (2026-12-05) what the Per-Day Shift Salary and Others parts of the rate paid (they add up to gross)
    "shiftSalaryAmount",
    "othersAmount",
    "bonus",
    "tiffin",
    "pf",
    "esi",
    "tds",
    "advance",
    "late",
    "others",
    "deductions",
    "net",
)


def _week_figures(p, values: dict, bd: dict | None) -> dict:
    """One weekly row's figures (the Salary Statement's own row values, so the page and the files agree)."""
    ded = (bd or {}).get("deductions") or {}
    late = ded.get("lateShiftPenalty")
    return {
        "payrollId": p.pk,
        "days": _num(values.get("days")),
        "shifts": _num(values.get("shifts")),
        "gross": _num(p.gross_salary),
        "shiftSalaryAmount": _num(values.get("shiftSalaryAmount", p.gross_salary)),
        "othersAmount": _num(values.get("othersAmount")),
        "shiftSalaryRate": values.get("shiftSalaryRate"),
        "othersRate": values.get("othersRate"),
        "bonus": _num(p.bonus),
        "tiffin": _num(getattr(p, "tiffin_allowance", 0)),  # production_tiffin.py, inside eSalary and net
        "eSalary": _num(values.get("eSalary")),
        "pf": _num(values.get("pf")),
        "esi": _num(values.get("esi")),
        "tds": _num(values.get("tds")),
        "advance": _num(values.get("advance")),
        "late": _num(late),
        "lateDays": int(values.get("late") or 0),
        "others": _num(values.get("others")),
        "deductions": _num(values.get("totalDeduction")),
        "net": _num(p.final_salary),
        "rate": _num(values.get("rate")),
        "paymentStatus": p.payment_status,
        "paidAt": p.payment_paid_at.isoformat() if p.payment_paid_at else None,
        "onHold": bool(p.on_hold),
        "newJoinerParked": bool(p.new_joiner_parked),
        "cleared": p.status == "paid",
        "partial": bool(p.paid_ranges),
    }


def _sum(weeks: list[dict]) -> dict:
    out = {k: round(sum(w[k] for w in weeks), 2) for k in SUM_KEYS}
    out["weeks"] = len(weeks)
    out["lateDays"] = sum(w.get("lateDays", 0) for w in weeks)
    return out


@dataclass
class Built:
    """A window worked out for the page (rows per worker, totals, counts)."""

    workers: list[dict]
    totals: dict
    counts: dict
    payrolls: list  # the weekly rows of the window's payroll (in payroll + paid), for the statement


def build(request, category: str, window: Range, wins: Windows, *, include_roster: bool = True) -> Built:
    """Every worker of the window in the caller's scope: the weekly rows stamped with the category (and the category's
    active workers now, so a missing week shows), each week's figures and state, their sums, who is held / waiting."""
    from .branch_scope import scope_to_branch
    from .compensation_shared import parse_join_date
    from .models import Employee, Payroll
    from .payroll_insights import KIND_PRODUCTION, breakdown_of, production_period, slip_key, slips_for
    from .payroll_statement_views import statement_rows
    from .production_coverage import spans_for_employees, subtract
    from .salary_revision import production_split
    from .unit_labels import unit_label

    weeks = wins.weeks_in(window)
    states = week_states(weeks)
    rows = list(
        scope_to_branch(window_rows(category, window, active_only=False), request, field="employee__branch_id")
        .select_related("employee", "employee__department", "employee__designation", "employee__branch")
        .defer("employee__photo_url")
        .order_by("employee__employee_code", "period_start", "id")
    )
    by_emp: dict[int, list] = {}
    for p in rows:
        by_emp.setdefault(p.employee_id, []).append(p)
    roster = {p.employee_id: p.employee for p in rows}
    if include_roster:
        for emp in (
            scope_to_branch(Employee.objects, request)
            .filter(employment_type=Employee.EMPLOYMENT_TYPE_PRODUCTION, status="active", production_pay_cycle=category)
            .select_related("department", "designation", "branch")
            .defer("photo_url")
        ):
            roster.setdefault(emp.id, emp)
    ids = list(roster)
    held = held_by_standing(ids, window)
    info = production_period(window[0], window[1], category)
    values, _no_slip, _mismatch = statement_rows(rows, KIND_PRODUCTION, info) if rows else ({}, 0, 0)
    slips = slips_for(rows) if rows else {}
    # the workers' rows of the window's weeks stamped with ANOTHER category (moved mid-window) and, for weeks with no row,
    # whether every day of the week was already paid for them (the old per-cycle payroll, before the switch-over)
    others: dict[int, dict] = {}
    if ids:
        for p in Payroll.objects.filter(
            employee_id__in=ids,
            salary_mode=Payroll.SALARY_MODE_SHIFT,
            pay_cycle=WEEKLY,
            period_start__gte=window[0],
            period_end__lte=window[1],
        ).exclude(id__in=[r.pk for r in rows]):
            others.setdefault(p.employee_id, {})[(p.period_start, p.period_end)] = p
    lacking = [i for i in ids if len({(r.period_start, r.period_end) for r in by_emp.get(i, [])}) < len(weeks)]
    spans = spans_for_employees(lacking) if lacking else {}

    workers = []
    totals_weeks: list[dict] = []
    counts = {
        "workers": 0,
        "inPayroll": 0,
        "held": 0,
        "newJoiners": 0,
        "missedPayroll": 0,
        "paid": 0,
        "notPaid": 0,
        "withMissingWeeks": 0,
        "rows": len(rows),
    }
    payrolls = []
    for emp_id, emp in roster.items():
        own = {(p.period_start, p.period_end): p for p in by_emp.get(emp_id, [])}
        joined = parse_join_date(emp.join_date)
        standing_held = emp_id in held
        week_rows, missing, in_pay = [], [], []
        for week in weeks:
            p = own.get(week)
            entry = {
                "periodStart": week[0].isoformat(),
                "periodEnd": week[1].isoformat(),
                "label": fmt_range(*week),
                "weekState": states[week]["state"],
                "weekFinalized": states[week]["finalized"],
            }
            if p is not None:
                status = _row_status(p, standing_held)
                figures = _week_figures(p, values.get(p.pk, {}), breakdown_of(slips.get(slip_key(p))))
                entry.update({"status": status, "statusLabel": ROW_STATUS_LABELS[status], **figures})
                if status in ("in_payroll", "paid"):
                    in_pay.append(entry)
                    payrolls.append(p)
            else:
                other = (others.get(emp_id) or {}).get(week)
                if other is not None:
                    status = "other_category"
                    entry.update(
                        {
                            "payrollId": other.pk,
                            "otherCategory": other.pay_category or other.pay_cycle,
                            "otherCategoryLabel": label_of(other.pay_category or other.pay_cycle or ""),
                        }
                    )
                elif joined is not None and joined > week[1]:
                    status = "before_join"
                else:
                    final_days = [(s.start, s.end) for s in spans.get(emp_id, []) if s.row.final]
                    if final_days and not subtract(week, final_days):
                        status = "covered"
                    else:
                        status = "not_in_week" if states[week]["finalized"] else "missing"
                        missing.append({**entry, "status": status})
                entry.update({"status": status, "statusLabel": ROW_STATUS_LABELS[status]})
            week_rows.append(entry)
        statuses = {w["status"] for w in week_rows}
        if not own and not missing:
            continue  # a worker of the category now with nothing in this window (joined later, or covered before)
        total = _sum(in_pay) if in_pay else {**{k: 0.0 for k in SUM_KEYS}, "weeks": 0, "lateDays": 0}
        payable = [w for w in in_pay if w["status"] == "in_payroll"]
        paid_weeks = [w for w in in_pay if w["status"] == "paid"]
        held_weeks = [w for w in week_rows if w["status"] == "held"]
        waiting = [w for w in week_rows if w["status"] == "new_joiner"]
        workers.append(
            {
                "employeeId": emp.id,
                "code": emp.employee_code,
                "name": f"{emp.first_name or ''} {emp.last_name or ''}".strip(),
                "department": emp.department.name if emp.department_id and emp.department else "",
                "designation": emp.designation.title if emp.designation_id and emp.designation else "",
                "unit": (unit_label(emp.branch) or emp.branch.name) if emp.branch_id and emp.branch else "",
                "status": (emp.status or "active").lower(),
                "category": emp.production_pay_cycle,
                "salaryPerShift": _num(emp.salary_per_shift) if emp.salary_per_shift else None,
                # (2026-12-05) the profile's Per-Day Shift Salary + Others now (each week's own split is on the week)
                "productionSplit": production_split.api_json(emp),
                "bankIssue": _bank_issue(emp),
                "weeks": week_rows,
                "totals": total,
                # paid / to pay by the window's Mark as Paid
                "payableNet": round(sum(w["net"] for w in payable), 2),
                "paidNet": round(sum(w["net"] for w in paid_weeks), 2),
                "heldNet": round(sum(w.get("net", 0) for w in held_weeks), 2),
                "waitingNet": round(sum(w.get("net", 0) for w in waiting), 2),
                "held": standing_held or bool(held_weeks),
                "heldByStanding": standing_held,
                "missingWeeks": [{k: m[k] for k in ("periodStart", "periodEnd", "label", "status")} for m in missing],
                "paymentStatus": "paid" if paid_weeks and not payable else "partly_paid" if paid_weeks else "not_paid",
                "inPayroll": bool(in_pay),
                "statuses": sorted(statuses),
            }
        )
        counts["workers"] += 1
        counts["inPayroll"] += 1 if in_pay else 0
        counts["held"] += 1 if (standing_held or held_weeks) else 0
        counts["newJoiners"] += 1 if waiting else 0
        counts["missedPayroll"] += 1 if "missed_payroll" in statuses else 0
        counts["paid"] += 1 if paid_weeks and not payable else 0
        counts["notPaid"] += 1 if payable else 0
        counts["withMissingWeeks"] += 1 if missing else 0
        totals_weeks.extend(in_pay)
    workers.sort(key=lambda w: (w["department"] or "~", w["code"] or "", w["name"].lower()))
    totals = _sum(totals_weeks) if totals_weeks else {**{k: 0.0 for k in SUM_KEYS}, "weeks": 0, "lateDays": 0}
    totals["payableNet"] = round(sum(w["payableNet"] for w in workers), 2)
    totals["paidNet"] = round(sum(w["paidNet"] for w in workers), 2)
    totals["heldNet"] = round(sum(w["heldNet"] for w in workers), 2)
    return Built(workers=workers, totals=totals, counts=counts, payrolls=payrolls)


def _bank_issue(emp) -> str | None:
    if not (emp.bank_account or "").strip():
        return "No bank account number"
    if not (emp.bank_ifsc or "").strip():
        return "No IFSC code"
    return None


# ─────────────────────────────────────────────────────────────────────────────
#  Where a window stands
# ─────────────────────────────────────────────────────────────────────────────


def finalize_blockers(
    category: str, window: Range, wins: Windows, weeks_info: list[dict], in_payroll: int
) -> list[str]:
    """Why the window cannot be finalized now (empty: it can)."""
    out = []
    label = window_label(category, window)
    if not wins.is_window(*window):
        out.append(f"{fmt_range(*window)} is not a {label_of(category)} window under the current first week.")
    waiting = [w for w in weeks_info if not w["finalized"]]
    if waiting:
        names = ", ".join(w["label"] for w in waiting)
        out.append(
            f"Finalize every week of {label} on the Weekly page first: {names} "
            f"{'is' if len(waiting) == 1 else 'are'} not finalized yet."
        )
    if in_payroll == 0 and not waiting:
        out.append(f"There is no {label_of(category)} payroll in {fmt_range(*window)}: nobody to pay.")
    return out


def unlock_blocker(category: str, window: Range, close) -> str | None:
    from .models import Payroll, ProductionPaymentBatch

    label = window_label(category, window)
    if close is None:
        return f"{label} is not finalized: there is nothing to unlock."
    if (
        close.paid_at is not None
        or ProductionPaymentBatch.objects.filter(cycle=category, period_start=window[0], period_end=window[1]).exists()
        or window_rows(category, window, active_only=False).filter(payment_status=Payroll.PAYMENT_PAID).exists()
    ):
        return "Paid: locked for good. Once a window is paid it can never be changed or unlocked."
    return None


def status(request, category: str, window: Range, ps=None) -> dict:
    """GET consolidated/window: where a window stands - its weeks and their Weekly-page states, the counts and sums (the
    caller's scope), why Finalize is blocked, its batches and what the caller may do."""
    from . import production_payment_batches as batches
    from . import production_period_workflow as wf
    from .user_settings import settings_for

    ps = ps or settings_for(request)
    wins = windows_for(ps, category)
    weeks = wins.weeks_in(window)
    states = week_states(weeks)
    today = _today()
    weeks_info = [week_json(w, states[w], today) for w in weeks]
    close = window_close(category, window)
    built = build(request, category, window, wins)
    company_in_payroll = window_rows(category, window).filter(wf.MAIN_Q).count()
    blockers = [] if close is not None else finalize_blockers(category, window, wins, weeks_info, company_in_payroll)
    state = window_state(close, weeks_info)
    unlock_problem = unlock_blocker(category, window, close) if close is not None else None
    whole = wf.is_whole_company(request)
    paid = bool(close and close.paid_at)
    return {
        "cycle": category,
        "label": label_of(category),
        "periodStart": window[0].isoformat(),
        "periodEnd": window[1].isoformat(),
        "periodLabel": fmt_range(*window),
        "days": (window[1] - window[0]).days + 1,
        "windowWeeks": WINDOW_WEEKS[category],
        "weeks": weeks_info,
        "weeksFinalized": sum(1 for w in weeks_info if w["finalized"]),
        "missingWeeks": [w for w in weeks_info if not w["finalized"]],
        "state": state,
        "stateLabel": STATE_LABELS[state],
        "locked": close is not None,
        "ended": window[1] < today,
        "isWindow": wins.is_window(*window),
        "finalizedAt": close.finalized_at.isoformat() if close else None,
        "finalizedBy": (close.finalized_by or None) if close else None,
        "paidAt": close.paid_at.isoformat() if paid else None,
        "paidBy": (close.paid_by or None) if paid else None,
        "paidOn": close.paid_on.isoformat() if paid and close.paid_on else None,
        "snapshot": (close.snapshot or None) if close else None,
        "counts": built.counts,
        "totals": built.totals,
        "finalizeBlockers": blockers,
        "unlockBlocked": unlock_problem,
        "wholeCompany": whole,
        "batches": batches.period_batches(category, window[0], window[1], request),
        "can": {
            "finalize": whole and close is None and not blockers and wf.can(request, wf.KEY_FINALIZE),
            "unlock": whole and close is not None and unlock_problem is None and wf.can(request, wf.KEY_FINALIZE),
            "markPaid": whole and close is not None and not paid and wf.can(request, wf.KEY_MARK_PAID),
            "hold": close is None and wf.can(request, wf.KEY_HOLD),
            "unhold": close is None and wf.can(request, wf.KEY_HOLD),
            "batches": wf.level(request, wf.KEY_BATCHES) != "hidden",
            "exports": wf.level(request, wf.KEY_EXPORTS) != "hidden",
            # Generate is on the Weekly page only
            "generate": False,
        },
    }


def rows_json(request, category: str, window: Range, ps=None) -> dict:
    """GET consolidated/rows: the window's workers, each with their weeks and sums (the page's table)."""
    from .user_settings import settings_for

    ps = ps or settings_for(request)
    wins = windows_for(ps, category)
    built = build(request, category, window, wins)
    return {
        "cycle": category,
        "label": label_of(category),
        "periodStart": window[0].isoformat(),
        "periodEnd": window[1].isoformat(),
        "periodLabel": fmt_range(*window),
        "weeks": [
            {"periodStart": w[0].isoformat(), "periodEnd": w[1].isoformat(), "label": fmt_range(*w)}
            for w in wins.weeks_in(window)
        ],
        "counts": built.counts,
        "totals": built.totals,
        "workers": built.workers,
    }


def windows_json(request, category: str, periods: list[Range], wins: Windows, nxt: Range | None) -> list[dict]:
    """The window picker: each window with its state, its weeks' states and how many rows it holds (two queries + one per
    window's weeks)."""
    from django.db.models import Count

    from .branch_scope import scope_to_branch

    if not periods:
        return []
    today = _today()
    weeks_of = {w: wins.weeks_in(w) for w in periods}
    every_week = sorted({wk for ws in weeks_of.values() for wk in ws})
    states = week_states(every_week)
    closes = {
        (c.period_start, c.period_end): c
        for c in _closes(category).filter(
            period_start__lte=max(p[1] for p in periods), period_end__gte=min(p[0] for p in periods)
        )
    }
    first, last = min(p[0] for p in periods), max(p[1] for p in periods)
    rows = scope_to_branch(window_rows(category, (first, last)), request, field="employee__branch_id")
    counted = {
        (r["period_start"], r["period_end"]): r["n"]
        for r in rows.values("period_start", "period_end").annotate(n=Count("id"))
    }
    out = []
    for window in periods:
        weeks_info = [week_json(w, states[w], today) for w in weeks_of[window]]
        close = closes.get(window)
        state = window_state(close, weeks_info)
        out.append(
            {
                "periodStart": window[0].isoformat(),
                "periodEnd": window[1].isoformat(),
                "label": fmt_range(*window),
                "days": (window[1] - window[0]).days + 1,
                "weeks": weeks_info,
                "weeksFinalized": sum(1 for w in weeks_info if w["finalized"]),
                "state": state,
                "stateLabel": STATE_LABELS[state],
                "ended": window[1] < today,
                "isNext": window == nxt,
                "rows": sum(counted.get(w, 0) for w in weeks_of[window]),
                "paid": bool(close and close.paid_at),
            }
        )
    return out


def schedule_json(request, category: str, ps, proposed: date | None = None, today: date | None = None) -> dict:
    """GET consolidated/schedule: the category's first week (saved or derived), the last finalized window, and the windows
    around today with their weeks and states. With `proposed` (a first week not saved yet): the same worked out for it,
    or why it cannot be saved."""
    today = today or _today()
    weeks = week_schedule(ps)
    edge = frontier(category)
    current_first, saved = first_week(ps, category, weeks)
    out = {
        "cycle": category,
        "label": label_of(category),
        "windowWeeks": WINDOW_WEEKS[category],
        "firstWeek": current_first.isoformat() if current_first else None,
        "firstWeekSaved": saved,
        "frontier": edge.isoformat() if edge else None,
        "weekStart": cycle_config(ps, WEEKLY).week_start,
        "problem": None,
        "windows": [],
        "proposed": None,
    }

    def around(anchor: date) -> list[dict]:
        wins = Windows(category, weeks, anchor, closed_windows(category))
        current = wins.window_of(today)
        periods = [wins.before(wins.before(current)), wins.before(current), current, wins.after(current)]
        periods.append(wins.after(periods[-1]))
        nxt = next_window(ps, category, today, wins) if anchor == current_first else None
        return windows_json(request, category, sorted(set(periods), reverse=True), wins, nxt)

    if current_first is None:
        out["problem"] = first_week_json(ps, category)["firstWeekProblem"]
    else:
        out["windows"] = around(current_first)
    if proposed is not None:
        problem = anchor_problem(weeks, category, proposed, edge)
        out["proposed"] = {
            "firstWeek": proposed.isoformat(),
            "problem": problem,
            "windows": [] if problem else around(proposed),
        }
    return out


# ─────────────────────────────────────────────────────────────────────────────
#  Actions (the CALLER checks rights; finalize / unlock / mark paid also take the payroll run slot)
# ─────────────────────────────────────────────────────────────────────────────


def finalize(category: str, window: Range, actor: str, ps) -> object:
    """Finalize a window: every week of it finalized on the Weekly page first. Records the close (snapshot with the weeks
    and the sums) and flags the rows of workers held by their standing as on hold (so they are listed on their week's Hold
    page and can be moved to Missed Payroll from there). Raises ConsolidationRefused."""
    from .models import Payroll, ProductionPeriodClose
    from .production_period_workflow import MAIN_Q

    wins = windows_for(ps, category)
    weeks = wins.weeks_in(window)
    states = week_states(weeks)
    weeks_info = [week_json(w, states[w]) for w in weeks]
    label = window_label(category, window)
    if window_close(category, window) is not None:
        raise ConsolidationRefused(f"{label} was already finalized.")
    main = window_rows(category, window).filter(MAIN_Q)
    blockers = finalize_blockers(category, window, wins, weeks_info, main.count())
    if blockers:
        raise ConsolidationRefused(
            " ".join(blockers),
            details={"missingWeeks": [w for w in weeks_info if not w["finalized"]]},
        )
    now = timezone.now()
    with transaction.atomic():
        held = held_by_standing(set(main.values_list("employee_id", flat=True)), window)
        if held:
            main.filter(employee_id__in=held).exclude(payment_status=Payroll.PAYMENT_PAID).update(
                on_hold=True, hold_changed_at=now, hold_changed_by=actor
            )
        agg_rows = window_rows(category, window).filter(MAIN_Q)
        stamps = agg_rows.aggregate(first=Min("created_at"), last=Max("updated_at"))
        net = sum((Decimal(str(v)) for v in agg_rows.values_list("final_salary", flat=True)), Decimal("0"))
        snapshot = {
            "consolidated": True,
            "weeks": [{"periodStart": w["periodStart"], "periodEnd": w["periodEnd"]} for w in weeks_info],
            "inPayroll": agg_rows.values("employee_id").distinct().count(),
            "rows": agg_rows.count(),
            "mainNet": float(net),
            "onHold": window_rows(category, window).filter(on_hold=True).values("employee_id").distinct().count(),
            "newJoiners": window_rows(category, window).filter(new_joiner_parked=True).count(),
        }
        try:
            with transaction.atomic():
                return ProductionPeriodClose.objects.create(
                    cycle=category,
                    period_start=window[0],
                    period_end=window[1],
                    finalized_at=now,
                    finalized_by=actor,
                    first_generated_at=stamps["first"],
                    last_computed_at=stamps["last"],
                    snapshot=snapshot,
                )
        except IntegrityError:
            raise ConsolidationRefused(
                f"{fmt_range(*window)} is already a finalized {label_of(category)} period (an old per-cycle period with "
                "the same dates): it cannot be finalized again."
            ) from None


def unlock(category: str, window: Range, actor: str, reason: str) -> dict:
    """Unlock a finalized, unpaid window (back to open). Returns what the close said (the audit log)."""
    from .models import ProductionPeriodClose

    with transaction.atomic():
        close = (
            ProductionPeriodClose.objects.select_for_update()
            .filter(cycle=category, period_start=window[0], period_end=window[1], snapshot__consolidated=True)
            .first()
        )
        problem = unlock_blocker(category, window, close)
        if problem:
            raise ConsolidationRefused(problem)
        was = {
            "finalizedAt": close.finalized_at.isoformat(),
            "finalizedBy": close.finalized_by or None,
            "snapshot": close.snapshot or {},
            "unlockedBy": actor,
            "reason": reason,
        }
        close.delete()
    return was


def mark_paid(category: str, window: Range, paid_on: date, actor: str):
    """Mark as Paid: every row payable_rows() names gets payment status Paid and goes into ONE new batch of the window, in
    one transaction (the close is locked first: a second request waits and is refused). Returns (close, rows paid, batch or
    None). Raises ConsolidationRefused."""
    from . import production_payment_batches as batches
    from .models import Payroll, ProductionPeriodClose

    label = window_label(category, window)
    with transaction.atomic():
        close = (
            ProductionPeriodClose.objects.select_for_update()
            .filter(cycle=category, period_start=window[0], period_end=window[1], snapshot__consolidated=True)
            .first()
        )
        if close is None:
            raise ConsolidationRefused(f"{label} is not finalized yet: finalize it first.")
        if close.paid_at is not None:
            raise ConsolidationRefused(f"{label} was already marked as paid.")
        now = timezone.now()
        close.paid_at, close.paid_by, close.paid_on = now, actor, paid_on
        close.save(update_fields=["paid_at", "paid_by", "paid_on"])
        rows = list(
            payable_rows(category, window).only("id", "employee_id", "final_salary").order_by("employee_id", "id")
        )
        Payroll.objects.filter(id__in=[p.pk for p in rows]).update(
            payment_status=Payroll.PAYMENT_PAID, payment_paid_at=now, payment_paid_by=actor
        )
        batch = batches.make_batch(category, window[0], window[1], rows, actor, paid_on, now) if rows else None
    return close, len(rows), batch


def hold_workers(emps, category: str, window: Range, hold: bool, actor: str, reason: str = "") -> dict:
    """Hold (until Unhold) / Unhold workers from the window on, while it is not finalized (production_period_workflow.
    hold_workers with the window as the period: the worker's standing, and every changeable row of theirs from the window
    on, including rows in finalized weeks of a window that is not finalized - hold_kept)."""
    from . import production_period_workflow as wf

    if window_close(category, window) is not None:
        raise wf.PeriodLocked(f"{window_label(category, window)} is finalized: Hold / Unhold only while it is open.")
    return wf.hold_workers(emps, category, window[0], window[1], hold, actor, reason)


# ─────────────────────────────────────────────────────────────────────────────
#  The statement of a window (and of a consolidated batch): one line per worker, the weeks added up
# ─────────────────────────────────────────────────────────────────────────────

# the statement columns that add up over the weeks (the rate and the remarks do not)
STATEMENT_SUM_KEYS = (
    "days",
    "worked",
    "absent",
    "late",
    "shifts",
    "wages",
    "shiftSalaryAmount",
    "othersAmount",
    "bonus",
    "tiffin",
    "eSalary",
    "advance",
    "esi",
    "pf",
    "tds",
    "others",
    "totalDeduction",
    "net",
)
# (2026-12-05) the Per-Day Shift Salary / Others rates of a combined line: shown when every week had the same, else None
# (a rate changed inside the window; the amounts above are still each week's own, added up)
STATEMENT_SAME_KEYS = ("shiftSalaryRate", "othersRate")


def combine_values(payrolls: list, values: dict[int, dict]) -> tuple[list, dict[int, dict], dict[int, list[dict]]]:
    """(one representative payroll per worker - their latest week -, {its id: the worker's combined statement values},
    {its id: the worker's weekly values, oldest first}). Each money / day column is the sum of the weeks."""
    by_emp: dict[int, list] = {}
    for p in sorted(payrolls, key=lambda p: (p.employee_id, p.period_start, p.id)):
        by_emp.setdefault(p.employee_id, []).append(p)
    reps, combined, weekly = [], {}, {}
    for _emp_id, own in by_emp.items():
        rep = own[-1]
        reps.append(rep)
        base = dict(values[rep.pk])
        for key in STATEMENT_SUM_KEYS:
            parts = [values[p.pk].get(key) for p in own]
            if all(v is None for v in parts):
                base[key] = None
                continue
            total = sum((Decimal(str(v)) for v in parts if v is not None), Decimal("0"))
            base[key] = float(total) if key not in ("late",) else int(total)
        for key in STATEMENT_SAME_KEYS:
            seen = {values[p.pk].get(key) for p in own}
            base[key] = seen.pop() if len(seen) == 1 else None
        remarks = [r for r in dict.fromkeys(values[p.pk].get("remarks") or "" for p in own) if r]
        span = f"{len(own)} WEEK{'S' if len(own) != 1 else ''}"
        base["remarks"] = ", ".join([span, *remarks])
        combined[rep.pk] = base
        weekly[rep.pk] = [
            {
                "payrollId": p.pk,
                "periodStart": p.period_start.isoformat(),
                "periodEnd": p.period_end.isoformat(),
                "label": fmt_range(p.period_start, p.period_end),
                "values": values[p.pk],
            }
            for p in own
        ]
    return reps, combined, weekly


def statement(request, category: str, window: Range, payrolls: list, *, title: str | None = None, batch=None) -> dict:
    """The Production Salary Statement of a window (or of a consolidated batch): the Salary Statement's own row builder for
    every weekly row, then one line per worker with the weeks added up, under the department bands, each line carrying its
    weeks (`weeks`). The same shape as GET payroll/production/salary-statement plus `consolidated`."""
    from .models import Payroll, PayrollSettings
    from .payroll_insights import KIND_PRODUCTION, ddmmyyyy, production_period
    from .payroll_statement_views import _groups, _sum_row, production_columns, statement_notes, statement_rows

    info = production_period(window[0], window[1], category)
    columns = production_columns()
    values, no_slip, mismatched = statement_rows(payrolls, KIND_PRODUCTION, info) if payrolls else ({}, 0, 0)
    reps, combined, weekly = combine_values(payrolls, values)
    groups = _groups(reps, combined, columns)
    for group in groups:
        for row in group["rows"]:
            row["weeks"] = weekly.get(row["payrollId"], [])
    every_row = [row for group in groups for row in group["rows"]]
    ps = PayrollSettings.objects.filter(pk=1).first()
    company = ((getattr(ps, "slip_company_name", "") or getattr(ps, "company_name", "")) if ps else "") or "UK TEXTILES"
    from_label, to_label = ddmmyyyy(window[0]), ddmmyyyy(window[1])
    cleared = sum(1 for p in reps if p.status == Payroll.STATUS_PAID)
    notes = [
        f"{label_of(category)} window {fmt_range(*window)}: the WEEKLY payroll of the {label_of(category)} workers added up "
        "per worker (owner 2026-12-04: payroll is generated and finalized weekly, the category decides when it is paid). "
        "Each line is the sum of the worker's weeks in the window; Remarks says how many weeks.",
        *statement_notes(KIND_PRODUCTION, no_slip, mismatched),
    ]
    out = {
        "kind": KIND_PRODUCTION,
        "company": {"name": company.upper(), "branchLabel": None},
        "title": title or f"Production Salary Statement ({label_of(category)}) From {from_label} To {to_label}",
        "period": {**info, "fromLabel": from_label, "toLabel": to_label},
        "generatedAt": timezone.now().isoformat(),
        "columns": columns,
        "groups": groups,
        "total": _sum_row(every_row, columns, "Grand total"),
        "counts": {
            "employees": len(reps),
            "departments": len(groups),
            "paid": cleared,
            "pending": len(reps) - cleared,
            "weeklyRows": len(payrolls),
        },
        "notes": notes,
        "consolidated": {
            "cycle": category,
            "weeks": sorted({(p.period_start, p.period_end) for p in payrolls}),
        },
    }
    out["consolidated"]["weeks"] = [
        {"periodStart": a.isoformat(), "periodEnd": b.isoformat(), "label": fmt_range(a, b)}
        for a, b in out["consolidated"]["weeks"]
    ]
    if batch is not None:
        from .production_payment_batches import batch_json

        out["batch"] = batch_json(batch)
    return out


def statement_payrolls(request, category: str, window: Range) -> list:
    """The weekly rows a window's statement lists: its payroll (in payroll or paid; not held, parked or a Missed Payroll
    row), active workers, the caller's scope, with what the statement reads."""
    from .branch_scope import scope_to_branch
    from .production_period_workflow import MAIN_Q

    rows = scope_to_branch(window_rows(category, window).filter(MAIN_Q), request, field="employee__branch_id")
    held = held_by_standing(set(rows.values_list("employee_id", flat=True)), window)
    from .models import Payroll

    # a worker held by their standing is out of an unpaid window's payroll (their paid weeks stay listed)
    if held:
        rows = rows.exclude(Q(employee_id__in=held) & ~Q(payment_status=Payroll.PAYMENT_PAID))
    return list(
        rows.select_related("employee", "employee__department", "employee__designation", "employee__branch")
        .defer("employee__photo_url")
        .order_by("employee__employee_code", "period_start", "id")
    )


# ─────────────────────────────────────────────────────────────────────────────
#  History: the old per-cycle periods (before 2026-12-04)
# ─────────────────────────────────────────────────────────────────────────────


def history_json(request, category: str) -> dict:
    """GET consolidated/history: the category's OLD per-cycle periods (generated on the BiWeekly / Monthly cycle itself
    before the weekly source of truth), newest first, so the page can still open them read-only (their status, records,
    batches and files are the old period endpoints, `history: true`). A period = rows generated on the cycle
    (pay_cycle = category, never a Missed Payroll row) or a non-consolidated ProductionPeriodClose of it. Each says its
    state (generated = an old draft, replaced when its weeks are generated; finalized; paid), its rows, net and paid rows
    in the caller's scope (active workers) and its batches. Windows (consolidated closes) are never listed here."""
    from django.db.models import Count, Sum

    from .branch_scope import scope_to_branch
    from .models import Payroll, ProductionPaymentBatch, ProductionPeriodClose
    from .production_period_workflow import STATE_LABELS as PERIOD_STATE_LABELS
    from .production_period_workflow import is_consolidated_close, state_of

    rows = Payroll.objects.filter(salary_mode=Payroll.SALARY_MODE_SHIFT, pay_cycle=category).exclude(
        source=Payroll.SOURCE_MISSED_PAYROLL
    )
    every = {(a, b) for a, b in rows.values_list("period_start", "period_end").distinct() if a and b}
    closes = {
        (c.period_start, c.period_end): c
        for c in ProductionPeriodClose.objects.filter(cycle=category)
        if not is_consolidated_close(c)
    }
    periods = sorted(every | set(closes), reverse=True)
    scoped = scope_to_branch(rows.filter(employee__status="active"), request, field="employee__branch_id")
    counted = {
        (r["period_start"], r["period_end"]): r
        for r in scoped.values("period_start", "period_end").annotate(
            n=Count("id"),
            net=Sum("final_salary"),
            paid=Count("id", filter=Q(payment_status=Payroll.PAYMENT_PAID)),
        )
    }
    batch_counts = {
        (r["period_start"], r["period_end"]): r["n"]
        for r in ProductionPaymentBatch.objects.filter(cycle=category)
        .values("period_start", "period_end")
        .annotate(n=Count("id"))
    }
    company = {
        (r["period_start"], r["period_end"]): r["n"]
        for r in rows.values("period_start", "period_end").annotate(n=Count("id"))
    }
    out = []
    for start, end in periods:
        row = counted.get((start, end)) or {}
        close = closes.get((start, end))
        state = state_of(close, company.get((start, end), 0))
        paid = bool(close and close.paid_at)
        out.append(
            {
                "periodStart": start.isoformat(),
                "periodEnd": end.isoformat(),
                "label": fmt_range(start, end),
                "days": (end - start).days + 1,
                "state": state,
                "stateLabel": PERIOD_STATE_LABELS[state],
                "rows": int(row.get("n") or 0),
                "net": float(row.get("net") or 0),
                "paidRows": int(row.get("paid") or 0),
                "finalizedAt": close.finalized_at.isoformat() if close and close.finalized_at else None,
                "paidOn": close.paid_on.isoformat() if paid and close.paid_on else None,
                "batches": batch_counts.get((start, end), 0),
            }
        )
    return {"cycle": category, "label": label_of(category), "periods": out}


# ─────────────────────────────────────────────────────────────────────────────
#  Request parsing shared by the views
# ─────────────────────────────────────────────────────────────────────────────


def parse_category(raw) -> str:
    category = normalize_cycle(raw)
    if category not in CONSOLIDATED:
        raise ConsolidationRefused("Choose biweekly or monthly: their windows consolidate the weekly payroll.", 400)
    return category


def parse_window(source, ps, category: str) -> Range:
    """The window a query / body names (periodStart + periodEnd, or windowStart + windowEnd): one of the category's
    windows, or a finalized one. Without dates: the next window due. Raises ConsolidationRefused (400)."""
    start_raw = source.get("periodStart") or source.get("windowStart") or source.get("start")
    end_raw = source.get("periodEnd") or source.get("windowEnd") or source.get("end")
    try:
        wins = windows_for(ps, category)
    except InvalidPeriodConfig as exc:
        raise ConsolidationRefused(str(exc), 400) from None
    if not start_raw and not end_raw:
        return next_window(ps, category, wins=wins)
    try:
        start, end = date.fromisoformat(str(start_raw)[:10]), date.fromisoformat(str(end_raw)[:10])
    except ValueError:
        raise ConsolidationRefused("periodStart and periodEnd must be dates (YYYY-MM-DD).", 400) from None
    if (start, end) in set(closed_windows(category)) or wins.is_window(start, end):
        return start, end
    held = wins.window_of(start)
    raise ConsolidationRefused(
        f"{start.isoformat()} to {end.isoformat()} is not a {label_of(category)} window. The window holding "
        f"{start.isoformat()} is {held[0].isoformat()} to {held[1].isoformat()}.",
        400,
    )


# ─────────────────────────────────────────────────────────────────────────────
#  A Settings save of a first week (PUT /api/payroll-settings, prodCycles {biweekly|monthly: {firstWeek}})
# ─────────────────────────────────────────────────────────────────────────────


def first_week_changes(ps, before, after, patch) -> tuple[list[dict], str | None]:
    """(one change per category whose first week changed - for the audit log -, a problem sentence or None). `before` /
    `after`: prod_cycles as stored and as it would be saved. A first week must be the first day of a weekly period (on
    the weekly schedule as saved) and after the category's last finalized window; clearing it goes back to the derived
    one."""
    from .production_schedule_actions import _Cycles

    changes: list[dict] = []
    for name, values in (patch or {}).items():
        category = normalize_cycle(name)
        if category not in CONSOLIDATED or not isinstance(values, dict) or "firstWeek" not in values:
            continue
        old_ps, new_ps = _Cycles(before, ps), _Cycles(after, ps)
        try:
            old_day, old_saved = first_week(old_ps, category)
            new_day, new_saved = first_week(new_ps, category)
            weeks = week_schedule(new_ps)
        except InvalidPeriodConfig as exc:
            return [], str(exc)
        if new_saved and new_day is not None:
            problem = anchor_problem(weeks, category, new_day, frontier(category))
            if problem:
                return [], problem
        if (old_day, old_saved) == (new_day, new_saved):
            continue
        changes.append(
            {
                "cycle": category,
                "label": label_of(category),
                "old": {"firstWeek": old_day.isoformat() if old_day else None, "saved": old_saved},
                "new": {"firstWeek": new_day.isoformat() if new_day else None, "saved": new_saved},
                "frontier": (frontier(category) or None) and frontier(category).isoformat(),
            }
        )
    return changes, None


def first_week_change_text(change: dict) -> str:
    label = change["label"]
    old, new = change["old"], change["new"]
    was = f"{old['firstWeek'] or '(none)'}{'' if old['saved'] else ' (derived)'}"
    now = f"{new['firstWeek'] or '(none)'}{'' if new['saved'] else ' (derived from the old first period start)'}"
    return (
        f"{label} first week changed (Settings > Production Payroll > {label}): {was} -> {now}; its windows of "
        f"{WINDOW_WEEKS[change['cycle']]} weekly periods are counted from it"
        + (f" (windows up to {change['frontier']} are finalized and never move)" if change.get("frontier") else "")
    )
