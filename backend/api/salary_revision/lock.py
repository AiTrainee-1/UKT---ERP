"""The salary lock (owner 2026-12-04): the salary entered when an employee is CREATED is their fixed salary. Afterwards no
employee update path may change it - Edit Employee / Employee Management, the Employee Profile, Bulk Upload, Factory
Employees -> Set payroll - only an approved Promotion & Increment request (service.apply) or a data migration writes it.

Locked: the monthly salary (salary_amount) and its 50% + 50% split, the production Overall Shift Salary (salary_per_shift) and
its Per-Day Shift Salary / Others split, and the salary type (salary_type, Monthly / Weekly: owner 2026-12-04, fixed when the employee is created).
Every update path calls `refusal()` with the camelCase body it received and answers 409 code "salary_locked".

Sending the SAME values back is not a change (the forms send the whole employee), and a salary that is still EMPTY (none,
or 0) may be filled once: that is the employee's first salary (for example a staff employee moved to production has no
rate per shift yet). Clearing a salary is a change.
"""

from __future__ import annotations

from decimal import Decimal, InvalidOperation

from .. import salary_split
from . import production_split

CODE = "salary_locked"
MESSAGE = (
    "Salary can only be changed through Promotion & Increment: raise a request there (HR -> Promotion & Increment). "
    "It takes effect once the approver approves it."
)
FIELD_LABELS = {
    "salaryAmount": "The salary",
    "salaryPerShift": "The salary per shift",
    "salaryBreakup": "The salary split",
    "productionSplit": "The Per-Day Shift Salary / Others split",
    "salaryType": "The salary type",
}


def _decimal(value) -> Decimal | None:
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    try:
        return Decimal(str(value).strip())
    except (InvalidOperation, ValueError):
        return None


def _empty(value) -> bool:
    return value is None or Decimal(str(value)) <= 0


TYPE_MESSAGE = "The salary type (Monthly / Weekly) is fixed when the employee is created and cannot be changed."


def message_for(field: str) -> str:
    if field == "salaryType":
        return TYPE_MESSAGE
    return f"{FIELD_LABELS.get(field, 'The salary')} cannot be changed here. {MESSAGE}"


def amount_changes(current, new) -> bool:
    """A change of a salary that is already set (filling an empty one is not)."""
    if _empty(current):
        return False
    if new is None:
        return True  # clearing it
    return Decimal(str(new)) != Decimal(str(current))


def refusal(emp, data) -> tuple[str, str] | None:
    """(message, field) when this update body changes the employee's salary, else None. `data` is the camelCase body of
    the update (only the keys it carries are looked at)."""
    if not hasattr(data, "get"):
        return None
    if "salaryType" in data:
        # set when the employee is created (it defaults to monthly), so it is never "empty": any other value is a change
        current_type = (emp.salary_type or "").strip().lower()
        new_type = str(data.get("salaryType") or "").strip().lower()
        if current_type and new_type != current_type:
            return message_for("salaryType"), "salaryType"
    first_salary = "salaryAmount" in data and _empty(emp.salary_amount)
    first_rate = "salaryPerShift" in data and _empty(emp.salary_per_shift)
    if "salaryAmount" in data and amount_changes(emp.salary_amount, _decimal(data.get("salaryAmount"))):
        return message_for("salaryAmount"), "salaryAmount"
    if "salaryPerShift" in data and amount_changes(emp.salary_per_shift, _decimal(data.get("salaryPerShift"))):
        return message_for("salaryPerShift"), "salaryPerShift"
    submitted = data.get("salaryBreakup")
    if submitted not in (None, "") and not first_salary and not _empty(emp.salary_amount):
        parts, error = salary_split.parse_breakup(submitted)
        if error is None:
            shown, _recorded = salary_split.effective_split(emp)
            if parts != shown and parts != salary_split.breakup_of(emp):
                return message_for("salaryBreakup"), "salaryBreakup"
    submitted = data.get("productionSplit")
    if submitted not in (None, "") and not first_rate and not _empty(emp.salary_per_shift):
        parts, error = production_split.parse(submitted)
        if (
            error is None
            and parts != production_split.effective_split(emp)
            and parts != production_split.stored_of(emp)
        ):
            return message_for("productionSplit"), "productionSplit"
    return None


def refusal_body(problem: tuple[str, str]) -> dict:
    message, field = problem
    return {"error": message, "code": CODE, "field": field}
