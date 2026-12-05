"""Which pay periods a salary change may still reach (owner 2026-12-04: a finalized / paid period never changes - no
arrears), and how its effective date is described.

    staff        a change dated in month M applies to M and every later month. Refused when M or any later month is
                 finalized (Payroll Done, PayrollMonthClose) or one of those months' salary of the employee was paid.
    production   a change dated on day D applies to the pay week holding D and every later week. Refused when a finalized
                 period of the worker's pay cycle (ProductionPeriodClose; a worker with no cycle is paid on the Weekly
                 grid) or a paid payroll of the worker ends on or after D.

Read-only: nothing here writes, and the production payroll modules are only read (their workflow is being rebuilt).
"""

from __future__ import annotations

import calendar
from datetime import date, timedelta

from ..models import Payroll, PayrollMonthClose, ProductionPeriodClose
from ..models import SalaryRevision as R

MONTH_NAMES = (
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
)
MAX_DAYS_AHEAD = 366


def month_label(month: int, year: int) -> str:
    return f"{MONTH_NAMES[month - 1]} {year}"


def fmt_day(day: date) -> str:
    return f"{day.strftime('%a')} {day.day} {day.strftime('%b %Y')}"


def _next_month(month: int, year: int) -> tuple[int, int]:
    return (1, year + 1) if month == 12 else (month + 1, year)


# ─────────────────────────────── staff ───────────────────────────────


def staff_block(emp, day: date) -> str | None:
    """Why a staff change dated `day` cannot be made (a finalized or paid month on or after its month), or None."""
    key = day.year * 12 + day.month
    closes = [
        c for c in PayrollMonthClose.objects.only("month", "year", "paid_at") if c.year * 12 + c.month >= key
    ]  # a few rows: one per finalized month
    if closes:
        last = max(closes, key=lambda c: (c.year, c.month))
        state = "finalized and paid" if last.paid_at else "finalized (Payroll Done)"
        nm, ny = _next_month(last.month, last.year)
        return (
            f"{month_label(last.month, last.year)} payroll is already {state}, and a finalized month never changes. "
            f"A change dated {fmt_day(day)} would reach it, so the effective date must be in {month_label(nm, ny)} or "
            "later."
        )
    paid = (
        Payroll.objects.filter(
            employee_id=emp.pk,
            salary_mode=Payroll.SALARY_MODE_MONTHLY,
            payment_status=Payroll.PAYMENT_PAID,
        )
        .exclude(year__lt=day.year)
        .order_by("-year", "-month")
        .values_list("month", "year")
    )
    for month, year in paid:
        if year * 12 + month >= key:
            nm, ny = _next_month(month, year)
            return (
                f"The salary of {month_label(month, year)} was already paid to this employee, and a paid month never "
                f"changes. The effective date must be in {month_label(nm, ny)} or later."
            )
        break
    return None


def staff_first_open_day(emp, today: date) -> date:
    """The earliest effective date a staff change can have: the first day after the last finalized / paid month."""
    candidates = []
    last = PayrollMonthClose.objects.order_by("-year", "-month").values_list("month", "year").first()
    if last:
        candidates.append(last)
    paid = (
        Payroll.objects.filter(
            employee_id=emp.pk, salary_mode=Payroll.SALARY_MODE_MONTHLY, payment_status=Payroll.PAYMENT_PAID
        )
        .order_by("-year", "-month")
        .values_list("month", "year")
        .first()
    )
    if paid:
        candidates.append(paid)
    if not candidates:
        return date(today.year - 1, 1, 1)
    month, year = max(candidates, key=lambda c: (c[1], c[0]))
    nm, ny = _next_month(month, year)
    return date(ny, nm, 1)


def staff_effective_label(day: date) -> str:
    return f"{month_label(day.month, day.year)} payroll onwards"


def staff_generated_months(emp, day: date) -> list[str]:
    """The staff payroll months of the employee already worked out (and still open) that a change dated `day` reaches:
    they keep the old salary until HR generates them again."""
    rows = (
        Payroll.objects.filter(
            employee_id=emp.pk, salary_mode=Payroll.SALARY_MODE_MONTHLY, period_start__isnull=True, week_number=None
        )
        .exclude(year__lt=day.year)
        .values_list("month", "year")
    )
    key = day.year * 12 + day.month
    return [month_label(m, y) for m, y in sorted(set(rows), key=lambda r: (r[1], r[0])) if y * 12 + m >= key]


# ─────────────────────────────── production ───────────────────────────────


def _cycle_of(emp) -> str:
    from ..production_cycles import WEEKLY

    return emp.production_pay_cycle or WEEKLY


def production_block(emp, day: date) -> str | None:
    """Why a production change dated `day` cannot be made (a finalized period of the worker's cycle, or a paid payroll of
    the worker, ending on or after it), or None."""
    from ..production_cycles import CYCLE_LABELS

    cycle = _cycle_of(emp)
    close = (
        ProductionPeriodClose.objects.filter(cycle=cycle, period_end__gte=day)
        .order_by("-period_end")
        .only("period_start", "period_end", "paid_at")
        .first()
    )
    if close is not None:
        state = "finalized and paid" if close.paid_at else "finalized (Payroll Done)"
        return (
            f"{CYCLE_LABELS.get(cycle, cycle)} production payroll {fmt_day(close.period_start)} - "
            f"{fmt_day(close.period_end)} is already {state}, and a finalized period never changes. A rate change dated "
            f"{fmt_day(day)} would reach it, so the effective date must be {fmt_day(close.period_end + timedelta(days=1))} "
            "or later."
        )
    paid = (
        Payroll.objects.filter(
            employee_id=emp.pk,
            salary_mode=Payroll.SALARY_MODE_SHIFT,
            period_end__gte=day,
            payment_status=Payroll.PAYMENT_PAID,
        )
        .order_by("-period_end")
        .values_list("period_start", "period_end")
        .first()
    )
    if paid:
        start, end = paid
        return (
            f"This worker's production pay for {fmt_day(start)} - {fmt_day(end)} was already paid, and a paid period never "
            f"changes. The effective date must be {fmt_day(end + timedelta(days=1))} or later."
        )
    return None


def production_first_open_day(emp, today: date) -> date:
    cycle = _cycle_of(emp)
    ends = []
    close = ProductionPeriodClose.objects.filter(cycle=cycle).order_by("-period_end").values_list("period_end").first()
    if close:
        ends.append(close[0])
    paid = (
        Payroll.objects.filter(
            employee_id=emp.pk, salary_mode=Payroll.SALARY_MODE_SHIFT, payment_status=Payroll.PAYMENT_PAID
        )
        .exclude(period_end__isnull=True)
        .order_by("-period_end")
        .values_list("period_end")
        .first()
    )
    if paid:
        ends.append(paid[0])
    if not ends:
        return date(today.year - 1, 1, 1)
    return max(ends) + timedelta(days=1)


def production_week(day: date) -> tuple[date, date] | None:
    """The Weekly-grid pay week holding `day` (production payroll is generated on the Weekly grid), or None when it
    cannot be worked out. Read-only use of the production schedule."""
    try:
        from ..models import PayrollSettings
        from ..production_cycles import WEEKLY
        from ..production_schedule import schedule_of

        return schedule_of(PayrollSettings.get(), WEEKLY).period_of(day)
    except Exception:
        return None


def production_effective_label(day: date) -> str:
    week = production_week(day)
    if week is None:
        return f"The pay week holding {fmt_day(day)} onwards"
    start, end = week
    return f"Week {fmt_day(start)} - {fmt_day(end)} onwards"


def production_generated_periods(emp, day: date) -> list[str]:
    rows = (
        Payroll.objects.filter(employee_id=emp.pk, salary_mode=Payroll.SALARY_MODE_SHIFT, period_end__gte=day)
        .exclude(period_start__isnull=True)
        .order_by("period_start")
        .values_list("period_start", "period_end")
    )
    return [f"{fmt_day(s)} - {fmt_day(e)}" for s, e in rows]


# ─────────────────────────────── either kind ───────────────────────────────


def block(kind: str, emp, day: date) -> str | None:
    return staff_block(emp, day) if kind == R.KIND_STAFF else production_block(emp, day)


def first_open_day(kind: str, emp, today: date) -> date:
    return staff_first_open_day(emp, today) if kind == R.KIND_STAFF else production_first_open_day(emp, today)


def effective_label(kind: str, day: date) -> str:
    return staff_effective_label(day) if kind == R.KIND_STAFF else production_effective_label(day)


def payroll_note(revision) -> str | None:
    """For HR, once a change is approved: the open payrolls already worked out that it reaches (they pay the old figure
    until generated again). Nothing is regenerated here."""
    if revision.status not in R.IN_FORCE_STATUSES:
        return None
    emp, day = revision.employee, revision.effective_date
    if revision.kind == R.KIND_STAFF:
        months = staff_generated_months(emp, day)
        if not months:
            return None
        names = ", ".join(months)
        return (
            f"Already generated: {names} payroll. It keeps the old salary until it is generated again; finalized months "
            "never change."
        )
    periods = production_generated_periods(emp, day)
    if not periods:
        return None
    return (
        f"Already generated: production pay for {', '.join(periods[:4])}{' and more' if len(periods) > 4 else ''}. It "
        "keeps the old rate until it is generated again."
    )


def last_day_of_month(day: date) -> date:
    return date(day.year, day.month, calendar.monthrange(day.year, day.month)[1])
