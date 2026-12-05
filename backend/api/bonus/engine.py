"""The statutory bonus calculation, one category at a time (owner brief 2026-12-04).

For one employee and one financial year, with the rules of the employee's category and branch (rules.py):

    payslips      the employee's salary slips whose (year, month) falls in the year (the year starts in the category's
                  financial-year start month)
    bonus wage    the sum over those payslips of min(the payslip's wage, the wage ceiling); the payslip's wage is
                    staff        "basic": its Basic (default)        "gross": its earned gross
                    production   "gross": its whole period pay, which the engine stores in Basic (default)
                                 "basic": the Basic share of that pay, from the worker's rate split (Basic of the rate per
                                          shift, Promotion & Increment); a worker without a split counts the whole pay
    eligible      there is pay data, the latest payslip's wage (or the profile salary when there is no payslip) is at most
                  the eligibility limit, and - only when the minimum is enforced - the days worked reach the minimum
    days worked   present days + paid leave days over the year's payslips (a production payslip's present days are its
                  shifts)
    bonus         bonus wage x rate / 100, rounded as the category says (to the paisa by default)

Employees: the category's ACTIVE employees in the operator's branch scope, plus - when the category's rules include
leavers - its employees who are no longer active but have a payslip in the year (they left during it).

With the defaults (migration 0216 copied the old values into both categories) every figure is exactly what the single
Bonus page produced before the split (tests_bonus_split.IdenticalResultsTests proves it against a frozen copy of the old
calculation).
"""

from __future__ import annotations

from datetime import date
from decimal import ROUND_CEILING, ROUND_HALF_UP, Decimal

from .rules import CATEGORIES, BonusRules, RulesCache, category_of

ZERO = Decimal("0")
PAISA = Decimal("0.01")


# ── the financial year ───────────────────────────────────────────────────────────────────────────────────────────────


def fy_label_for_date(d: date, fy_start_month: int) -> str:
    start_year = d.year if d.month >= fy_start_month else d.year - 1
    return f"{start_year}-{str(start_year + 1)[-2:]}"


def fy_start_year(financial_year: str) -> int:
    from ..clock import ist_today

    try:
        return int(str(financial_year).split("-")[0])
    except (ValueError, AttributeError, IndexError):
        return ist_today().year


def fy_month_years(financial_year: str, fy_start_month: int) -> set[tuple[int, int]]:
    """{"2025-26", fy_start_month=4} -> {(2025,4), (2025,5), ..., (2026,3)}."""
    start_year = fy_start_year(financial_year)
    pairs = set()
    for i in range(12):
        raw = fy_start_month + i
        pairs.add((start_year + (raw - 1) // 12, ((raw - 1) % 12) + 1))
    return pairs


def fy_months_text(financial_year: str, fy_start_month: int) -> str:
    """ "Apr 2025 - Mar 2026" for a label and a start month."""
    pairs = sorted(fy_month_years(financial_year, fy_start_month))
    first, last = pairs[0], pairs[-1]
    name = lambda ym: date(ym[0], ym[1], 1).strftime("%b %Y")  # noqa: E731
    return f"{name(first)} - {name(last)}"


def current_fy(rules: BonusRules) -> str:
    from ..clock import ist_today

    return fy_label_for_date(ist_today(), int(rules.fy_start_month or 4))


def fy_options(rules: BonusRules, count: int = 6) -> list[str]:
    """The current financial year and the ones before it, newest first."""
    start = fy_start_year(current_fy(rules))
    return [f"{y}-{str(y + 1)[-2:]}" for y in range(start, start - count, -1)]


# ── one employee ─────────────────────────────────────────────────────────────────────────────────────────────────────


def basic_share(emp, rules: BonusRules) -> Decimal | None:
    """The Basic share of a production worker's pay (Basic of the rate per shift / the rate), when the production base is
    "basic" and the worker has a usable split; None = count the whole pay."""
    if rules.category != "production" or rules.base != "basic":
        return None
    rate = getattr(emp, "salary_per_shift", None) or ZERO
    basic = getattr(emp, "salary_basic", None) or ZERO
    if rate <= 0 or basic <= 0 or basic > rate:
        return None
    return Decimal(basic) / Decimal(rate)


def slip_wage(slip, rules: BonusRules, share: Decimal | None) -> Decimal:
    """What one payslip contributes before the ceiling (see the module docstring)."""
    if rules.category == "staff":
        return (slip.gross_salary or ZERO) if rules.base == "gross" else (slip.basic or ZERO)
    pay = slip.basic or ZERO
    if share is not None:
        return (pay * share).quantize(PAISA, rounding=ROUND_HALF_UP)
    return pay


def days_of(slip) -> Decimal:
    return (slip.present_days or ZERO) + (slip.paid_leave_days or ZERO)


def round_bonus(amount: Decimal, rounding: str) -> Decimal:
    if rounding == "rupee":
        return amount.quantize(Decimal("1"), rounding=ROUND_HALF_UP).quantize(PAISA)
    if rounding == "rupee_up":
        return amount.quantize(Decimal("1"), rounding=ROUND_CEILING).quantize(PAISA)
    return amount.quantize(PAISA)  # to the paisa, exactly as before the split


def _slip_order(slip):
    return (slip.year, slip.month, slip.period_end or slip.period_start or date.min, slip.id or 0)


def calculate(emp, financial_year: str, rules: BonusRules, slips=None) -> dict:
    """One employee's bonus row (nothing is written). `slips` = the employee's payslips already read (any years), else
    they are read here."""
    from ..models import SalarySlip

    month_years = fy_month_years(financial_year, int(rules.fy_start_month or 4))
    if slips is None:
        slips = SalarySlip.objects.filter(employee=emp)
    fy_slips = sorted((s for s in slips if (s.year, s.month) in month_years), key=_slip_order)

    share = basic_share(emp, rules)
    wages = [slip_wage(s, rules, share) for s in fy_slips]
    calculation_base = sum((min(w, rules.wage_ceiling) for w in wages), ZERO)
    days_worked = sum((days_of(s) for s in fy_slips), ZERO)
    monthly_wage = wages[-1] if fy_slips else (emp.salary_amount or ZERO)

    has_data = bool(fy_slips) or bool(emp.salary_amount)
    meets_min_days = days_worked >= rules.min_days_worked
    eligible = has_data and monthly_wage <= rules.eligibility_ceiling
    reason = None
    if not has_data:
        reason = "No salary or payroll data available"
    elif not eligible:
        reason = f"Monthly wage ₹{monthly_wage:,.2f} exceeds the ₹{rules.eligibility_ceiling:,.0f} eligibility ceiling"
    elif rules.enforce_min_days and not meets_min_days:
        eligible = False
        reason = (
            f"Worked {days_worked.normalize():f} day(s) in the year, fewer than the {rules.min_days_worked} required"
        )

    notes = []
    if eligible and not meets_min_days:
        notes.append(
            f"Worked {days_worked.normalize():f} day(s), fewer than the {rules.min_days_worked}-day minimum "
            "(the minimum is not enforced)"
        )
    if rules.category == "production" and rules.base == "basic" and share is None:
        notes.append("No Basic split on the rate: the whole pay is counted")
    left = emp.status != "active"

    bonus_amount = round_bonus(calculation_base * rules.percent / 100, rules.rounding) if eligible else Decimal("0.00")
    return {
        "employeeId": emp.id,
        "employeeCode": emp.employee_code,
        "employeeName": f"{emp.first_name} {emp.last_name}",
        "department": emp.department.name if emp.department_id and emp.department else None,
        "employmentType": emp.employment_type,
        "category": rules.category,
        "employeeStatus": emp.status,
        "leftDuringYear": left,
        "monthlyWage": float(monthly_wage),
        "eligible": eligible,
        "reason": reason,
        "notes": notes,
        "recordsConsidered": len(fy_slips),
        "daysWorked": float(days_worked),
        "minDaysWorked": rules.min_days_worked,
        "meetsMinDays": meets_min_days,
        "calculationBase": float(calculation_base),
        "bonusPercent": float(rules.percent),
        "bonusAmount": float(bonus_amount),
        "base": rules.base,
    }


# ── a whole category ─────────────────────────────────────────────────────────────────────────────────────────────────


def _category_filter(qs, category: str):
    return (
        qs.filter(employment_type="production")
        if category == "production"
        else qs.exclude(employment_type="production")
    )


def _leavers_possible(category: str) -> bool:
    """Does the company, or any branch, include leavers for this category? (Saves the query when nobody does.)"""
    from ..models import BonusBranchOverride

    from .rules import company_values

    if company_values(category)["include_leavers"]:
        return True
    return any(
        (row.overrides or {}).get("include_leavers") is True
        for row in BonusBranchOverride.objects.filter(category=category)
    )


def slips_by_employee(emp_ids, financial_year: str) -> dict[int, list]:
    """Every payslip of these employees in the two calendar years a financial year can touch."""
    from ..models import SalarySlip

    start = fy_start_year(financial_year)
    out: dict[int, list] = {i: [] for i in emp_ids}
    rows = SalarySlip.objects.filter(employee_id__in=list(emp_ids), year__in=[start, start + 1]).only(
        "id",
        "employee_id",
        "year",
        "month",
        "basic",
        "gross_salary",
        "present_days",
        "paid_leave_days",
        "period_start",
        "period_end",
    )
    for slip in rows:
        out.setdefault(slip.employee_id, []).append(slip)
    return out


def candidates(category: str, request, financial_year: str, cache: RulesCache) -> list:
    """The employees of a category this operator's branch scope covers: the active ones, and the leavers whose rules include
    them and who have a payslip in the year."""
    from ..branch_scope import scope_to_branch
    from ..models import Employee

    base = _category_filter(scope_to_branch(Employee.objects, request), category).select_related("department")
    people = list(base.filter(status="active"))
    if _leavers_possible(category):
        gone = list(base.exclude(status="active"))
        slips = slips_by_employee([e.id for e in gone], financial_year)
        for emp in gone:
            rules = cache.for_employee(emp)
            months = fy_month_years(financial_year, int(rules.fy_start_month or 4))
            if rules.include_leavers and any((s.year, s.month) in months for s in slips.get(emp.id, [])):
                people.append(emp)
    return people


def preview(category: str, request, financial_year: str, cache: RulesCache | None = None) -> tuple[list[dict], list]:
    """(rows, employees) of a category's preview for a year, in the order of the employees."""
    cache = cache or RulesCache()
    people = candidates(category, request, financial_year, cache)
    slips = slips_by_employee([e.id for e in people], financial_year)
    rows = [calculate(emp, financial_year, cache.for_employee(emp), slips.get(emp.id, [])) for emp in people]
    return rows, people


def totals(rows: list[dict]) -> dict:
    eligible = [r for r in rows if r["eligible"]]
    total = sum((Decimal(str(r["bonusAmount"])) for r in eligible), ZERO)
    return {
        "totalEmployees": len(rows),
        "totalEligible": len(eligible),
        "totalBonusAmount": float(total),
        "avgBonusAmount": float((total / len(eligible)).quantize(PAISA)) if eligible else 0.0,
        "leavers": sum(1 for r in rows if r["leftDuringYear"]),
    }


def generate(category: str, request, financial_year: str, computed_by: str) -> dict:
    """Write a register row for every ELIGIBLE employee of the category (a second run updates the year's rows in place,
    keeping their status). A row already marked Paid is never changed: the money has gone out."""
    from django.db import transaction

    from ..models import Bonus

    cache = RulesCache()
    rows, people = preview(category, request, financial_year, cache)
    by_id = {e.id: e for e in people}
    existing = {
        b.employee_id: b for b in Bonus.objects.filter(financial_year=financial_year, employee_id__in=list(by_id))
    }
    written = kept_paid = 0
    with transaction.atomic():
        for row in rows:
            if not row["eligible"]:
                continue
            emp = by_id[row["employeeId"]]
            current = existing.get(emp.id)
            if current is not None and current.status == Bonus.STATUS_PAID:
                kept_paid += 1
                continue
            Bonus.objects.update_or_create(
                employee=emp,
                financial_year=financial_year,
                defaults={
                    "category": category,
                    "records_considered": row["recordsConsidered"],
                    "calculation_base": Decimal(str(row["calculationBase"])),
                    "bonus_percent_applied": cache.for_employee(emp).percent,
                    "bonus_amount": Decimal(str(row["bonusAmount"])),
                    "days_worked": Decimal(str(row["daysWorked"])),
                    "computed_by": computed_by,
                },
            )
            written += 1
    return {"generated": written, "keptPaid": kept_paid}


__all__ = [
    "CATEGORIES",
    "calculate",
    "candidates",
    "category_of",
    "current_fy",
    "fy_label_for_date",
    "fy_month_years",
    "fy_options",
    "generate",
    "preview",
    "totals",
]
