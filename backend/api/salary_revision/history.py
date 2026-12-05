"""The salary in force for a pay period, from the approved change history (Promotion & Increment, owner 2026-12-04).

A change takes effect from the PAY PERIOD holding its effective date, and every later one:

    staff        the whole payroll month holding the date (and every later month)
    production   the pay week holding the date (and every later week)

So the salary of a period is the new figure of the latest approved change whose effective date falls on or before the
period's LAST day; before the first change it is that change's previous figure (the salary the employee was created
with); an employee with no approved change keeps the salary on the profile. An approved change counts as soon as it is
approved, also while its effective date is still ahead (the daily job writes it on the profile on that day), so a
payroll generated early in its period already pays the right figure. Finalized / paid periods are never generated again,
and a change can never be dated inside one (salary_revision.periods), so nothing paid ever moves (no arrears).

Effective dates only move forward (a request may not be dated before the last approved change), so "latest" is by
effective date, then approval time.

    staff_salary_for_month(emp, month, year) -> InForce(amount, split)     the staff payroll engines' figure
    staff_employee_for_month(emp, month, year)                               the employee as that month sees them
    staff_salaries_for_month(employees, month, year)                         the same figure for a list (one query)
    salary_on(emp, day)                                                      the staff salary of the month holding `day`
    production_rate_on(emp, day)                                             the rate of the period ENDING on `day`
    production_rate_for_period(emp, start, end) / production_split_on(...)  the production engine's figures (lead wires)
"""

from __future__ import annotations

import calendar
import copy
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from .. import salary_split
from ..models import SalaryRevision as R
from . import production_split


@dataclass(frozen=True)
class InForce:
    amount: Decimal | None
    split: dict | None  # camelCase JSON, as stored on the revision (None: none recorded)
    revision_id: int | None  # the approved change it comes from; None = the profile's own figure
    effective_date: date | None


def _approved(emp_id: int, kind: str) -> list:
    return list(
        R.objects.filter(employee_id=emp_id, kind=kind, status__in=R.IN_FORCE_STATUSES)
        .order_by("effective_date", "decided_at", "id")
        .values("id", "effective_date", "previous_amount", "new_amount", "previous_split", "new_split")
    )


def _in_force(rows: list, last_day: date) -> InForce | None:
    """From the approved changes (oldest first): the latest dated on / before `last_day`, else the first one's previous
    figures; None when there is no change at all."""
    if not rows:
        return None
    applies = [r for r in rows if r["effective_date"] <= last_day]
    if applies:
        r = applies[-1]
        return InForce(Decimal(str(r["new_amount"])), r["new_split"], r["id"], r["effective_date"])
    first = rows[0]
    previous = first["previous_amount"]
    return InForce(Decimal(str(previous)) if previous is not None else None, first["previous_split"], None, None)


def _month_end(month: int, year: int) -> date:
    return date(year, month, calendar.monthrange(year, month)[1])


# ─────────────────────────────── staff ───────────────────────────────


def staff_salary_for_month(emp, month: int, year: int) -> InForce:
    """The monthly salary (and its split) in force for a staff payroll month."""
    found = _in_force(_approved(emp.pk, R.KIND_STAFF), _month_end(month, year))
    if found is None:
        return InForce(emp.salary_amount, salary_split.json_of(emp), None, None)
    return found


def staff_salaries_for_month(employees, month: int, year: int) -> dict[int, Decimal | None]:
    """{employee id: the monthly salary in force for (month, year)} for a whole list in ONE query (list pages)."""
    employees = list(employees)
    rows_by_emp: dict[int, list] = {}
    for r in (
        R.objects.filter(employee_id__in=[e.pk for e in employees], kind=R.KIND_STAFF, status__in=R.IN_FORCE_STATUSES)
        .order_by("effective_date", "decided_at", "id")
        .values("employee_id", "id", "effective_date", "previous_amount", "new_amount", "previous_split", "new_split")
    ):
        rows_by_emp.setdefault(r["employee_id"], []).append(r)
    last_day = _month_end(month, year)
    out = {}
    for e in employees:
        found = _in_force(rows_by_emp.get(e.pk, []), last_day)
        out[e.pk] = e.salary_amount if found is None else found.amount
    return out


def salary_on(emp, day: date) -> Decimal | None:
    """The staff monthly salary in force for the payroll month holding `day` (the creation salary before any change)."""
    return staff_salary_for_month(emp, day.month, day.year).amount


def _split_parts(split_json) -> dict | None:
    if not isinstance(split_json, dict):
        return None
    parts, error = salary_split.parse_breakup(split_json)
    return None if error else parts


def staff_employee_for_month(emp, month: int, year: int):
    """The employee as the staff payroll of (month, year) must see them: the same object when the salary in force is the
    profile's, else an UNSAVED copy carrying that month's salary and split (salary_amount and the eight split columns),
    so every rule the engine applies (daily rate, Basic / HRA, the PF / ESI judged on the split, the payslip) follows the
    salary of that month. Never saved: the engines do not save the employee."""
    found = staff_salary_for_month(emp, month, year)
    if found.revision_id is None and found.amount == emp.salary_amount and found.split == salary_split.json_of(emp):
        return emp
    same_amount = (found.amount is None and emp.salary_amount is None) or (
        found.amount is not None
        and emp.salary_amount is not None
        and Decimal(str(found.amount)) == Decimal(str(emp.salary_amount))
    )
    parts = _split_parts(found.split)
    if same_amount and parts == salary_split.breakup_of(emp):
        return emp
    clone = copy.copy(emp)
    clone.salary_amount = found.amount
    salary_split.apply_to_employee(clone, parts)
    return clone


# ─────────────────────────────── production ───────────────────────────────


def production_rate_on(emp, day: date) -> Decimal | None:
    """The production rate per shift in force for a pay period ENDING on `day`: the latest approved change dated on or
    before it (so a change dated anywhere inside a week pays that whole week), else the creation rate. The production
    engine passes the period's END date (see production_rate_for_period)."""
    found = _in_force(_approved(emp.pk, R.KIND_PRODUCTION), day)
    if found is None:
        return emp.salary_per_shift
    return found.amount


def production_rate_for_period(emp, start: date, end: date) -> Decimal | None:
    """The rate per shift for the production pay period [start, end]: a change dated inside the period applies to the
    whole period and every later one (owner 2026-12-04)."""
    return production_rate_on(emp, end)


def production_employee_for_period(emp, start: date, end: date):
    """The employee as the production payroll of [start, end] must see them: the same object when the rate in force (and
    its Per-Day Shift Salary / Others split) is the profile's, else an UNSAVED copy carrying that period's rate and split,
    so pay, the late deduction, PF / ESI (on the Per-Day Shift Salary part) and the payslip follow that week. Never saved:
    the engine does not save the employee."""
    found = _in_force(_approved(emp.pk, R.KIND_PRODUCTION), end)
    if found is None:
        return emp  # no approved change: the profile's own rate and split
    rate = found.amount
    split = None
    if rate is not None and rate > 0:
        parts = production_split.from_json(found.split)
        if parts is None or production_split.validate(rate, parts) is not None:
            parts = production_split.default_split(rate)
        split = production_split.to_json(parts)
    current = emp.salary_per_shift
    same_rate = (rate is None and current is None) or (
        rate is not None and current is not None and Decimal(str(rate)) == Decimal(str(current))
    )
    if same_rate and split == production_split.to_json(production_split.effective_split(emp)):
        return emp
    clone = copy.copy(emp)
    clone.salary_per_shift = rate
    clone.production_split = split
    return clone


def production_split_on(emp, day: date) -> dict | None:
    """The Per-Day Shift Salary / Others split (camelCase JSON, adding up to the rate) for a period ending on `day`; None
    without a rate."""
    found = _in_force(_approved(emp.pk, R.KIND_PRODUCTION), day)
    if found is None:
        return production_split.to_json(production_split.effective_split(emp))
    if found.amount is None:
        return None
    parts = production_split.from_json(found.split)
    if parts is None or production_split.validate(found.amount, parts) is not None:
        parts = production_split.default_split(found.amount)
    return production_split.to_json(parts)
