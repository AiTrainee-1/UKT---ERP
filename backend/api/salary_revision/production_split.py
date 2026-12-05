"""The production salary structure (owner 2026-12-05): a production worker's Overall Shift Salary in two parts.

    Overall Shift Salary (Employee.salary_per_shift) = Per-Day Shift Salary + Others

For example 350 + 100 = 450. The two parts only describe the rate. Production pay stays as it was: earned shifts x the
Overall Shift Salary, so 0.25 of a shift pays 112.50 and 2 shifts pay 900. The one place the parts change a figure is PF /
ESI, which are worked out on the Per-Day Shift Salary part only, like staff Basic (pf_esi.production_shares).

Rules: the Per-Day Shift Salary is more than zero, Others is zero or more, and the two add up to the Overall Shift Salary
exactly (whole paise). A worker with nothing recorded has the whole rate as Per-Day Shift Salary and 0 Others.

Stored camelCase in Employee.production_split (db column production_rate_split) and on SalaryRevision.previous_split /
new_split (production rows):

    {"shiftSalary": 350.0, "others": 100.0}

A record in the older eight-part shape (owner 2026-12-04: {"basic": .., "da": .., ...}) is read as Basic = Per-Day Shift
Salary and the other seven added together = Others. The frontend has the same rules in `frontend/src/lib/production-split.ts`.
"""

from __future__ import annotations

from decimal import Decimal, InvalidOperation

from .. import salary_split as staff

SHIFT = "shift_salary"
OTHERS_KEY = "others"
COMPONENTS = (SHIFT, OTHERS_KEY)
JSON_KEYS = {SHIFT: "shiftSalary", OTHERS_KEY: "others"}
LABELS = {SHIFT: "Per-Day Shift Salary", OTHERS_KEY: "Others"}
OVERALL_LABEL = "Overall Shift Salary"
OTHERS = (OTHERS_KEY,)
ZERO = Decimal("0.00")
_TWO = Decimal("0.01")
_MAX = Decimal("999999.99")  # salary_per_shift is 8 digits with 2 decimals

# the older eight-part shape (2026-12-04): Basic was the shift salary, the other seven are Others now
_LEGACY_BASIC = "basic"
_LEGACY_OTHERS = tuple(staff.JSON_KEYS[c] for c in staff.COMPONENTS if c != "basic") + tuple(staff.LEGACY_JSON_KEYS)


def _q(value) -> Decimal:
    return Decimal(str(value)).quantize(_TWO)


def default_split(rate) -> dict[str, Decimal]:
    """The whole rate is the Per-Day Shift Salary, Others 0."""
    return {SHIFT: _q(rate), OTHERS_KEY: ZERO}


def validate(rate, parts: dict) -> str | None:
    """None when `parts` is a valid split of `rate`, else the first problem in plain words."""
    total = staff.to_paise(rate)
    if staff.to_paise(parts[OTHERS_KEY]) < 0:
        return "Others cannot be negative."
    if staff.to_paise(parts[SHIFT]) <= 0:
        return "Per-Day Shift Salary must be more than zero."
    added = staff.to_paise(parts[SHIFT]) + staff.to_paise(parts[OTHERS_KEY])
    if added != total:
        return (
            f"Per-Day Shift Salary + Others make {staff.rupees(staff.from_paise(added))} but the Overall Shift Salary "
            f"is {staff.rupees(staff.from_paise(total))}; the two must add up to it exactly."
        )
    return None


def _amount(value, label: str, *, required: bool) -> tuple[Decimal | None, str | None]:
    if value is None or (isinstance(value, str) and not value.strip()):
        return (None, f"Enter the {label}.") if required else (ZERO, None)
    if isinstance(value, bool):
        return None, f"{label} must be an amount."
    try:
        amount = Decimal(str(value).strip().replace(",", ""))
    except (InvalidOperation, ValueError):
        return None, f"{label} must be a number, got '{value}'."
    if not amount.is_finite():
        return None, f"{label} must be a number, got '{value}'."
    if amount < 0:
        return None, f"{label} cannot be negative."
    if amount != amount.quantize(_TWO):
        return None, f"{label} can have at most two decimal places."
    if amount > _MAX:
        return None, f"{label} is too large."
    return amount.quantize(_TWO), None


def parse(raw) -> tuple[dict[str, Decimal] | None, str | None]:
    """A submitted split: {"shiftSalary", "others"} (a missing Others counts as 0; the Per-Day Shift Salary is required).
    The older eight-part shape is still read (Basic = the shift salary, the rest added up = Others)."""
    if not isinstance(raw, dict):
        return None, "The salary split must be an object with the Per-Day Shift Salary and Others."
    if JSON_KEYS[SHIFT] not in raw and _LEGACY_BASIC in raw:
        shift, error = _amount(raw.get(_LEGACY_BASIC), LABELS[SHIFT], required=True)
        if error:
            return None, error
        others = ZERO
        for key in _LEGACY_OTHERS:
            value, error = _amount(raw.get(key), LABELS[OTHERS_KEY], required=False)
            if error:
                return None, error
            others += value
        return {SHIFT: shift, OTHERS_KEY: others.quantize(_TWO)}, None
    shift, error = _amount(raw.get(JSON_KEYS[SHIFT]), LABELS[SHIFT], required=True)
    if error:
        return None, error
    others, error = _amount(raw.get(JSON_KEYS[OTHERS_KEY]), LABELS[OTHERS_KEY], required=False)
    if error:
        return None, error
    return {SHIFT: shift, OTHERS_KEY: others}, None


def resolve(rate, submitted, stored) -> tuple[dict[str, Decimal] | None, str | None]:
    """The split to keep for a worker whose Overall Shift Salary is `rate`: (parts, error).

    * a submitted split is validated against the rate and used as given;
    * otherwise the stored Others is kept and the Per-Day Shift Salary takes the rest (refused when Others is the rate or
      more);
    * no stored split: the whole rate is the Per-Day Shift Salary.
    """
    if rate is None or Decimal(str(rate)) <= 0:
        return None, ("A salary split needs an Overall Shift Salary." if submitted is not None else None)
    if submitted is not None:
        parts, error = parse(submitted)
        if error:
            return None, error
        error = validate(rate, parts)
        return (None, error) if error else (parts, None)
    if not stored:
        return default_split(rate), None
    others = _q(stored.get(OTHERS_KEY, 0) or 0)
    shift = _q(rate) - others
    if shift <= 0:
        return None, (
            f"Others ({staff.rupees(others)}) leaves nothing for the Per-Day Shift Salary at an Overall Shift Salary of "
            f"{staff.rupees(rate)}: enter both parts."
        )
    return {SHIFT: shift, OTHERS_KEY: others}, None


def from_cells(shift, others, overall) -> tuple[Decimal | None, dict[str, Decimal] | None, str | None]:
    """(rate, parts, error) from the three salary cells of a form or a Bulk Upload row, any of which may be blank:

    * Per-Day Shift Salary (+ Others, blank = 0): the rate is their total; an Overall Shift Salary typed as well must
      equal it;
    * only an Overall Shift Salary (an older sheet's "Salary Per Shift"): all of it is the Per-Day Shift Salary, or the
      rest after Others when Others is typed;
    * all blank: (None, None, None) - no rate.
    """
    blank = lambda v: v is None or (isinstance(v, str) and not v.strip())  # noqa: E731
    if blank(shift) and blank(others) and blank(overall):
        return None, None, None
    total = None
    if not blank(overall):
        total, error = _amount(overall, OVERALL_LABEL, required=True)
        if error:
            return None, None, error
    other_amount, error = _amount(others, LABELS[OTHERS_KEY], required=False)
    if error:
        return None, None, error
    if blank(shift):
        if total is None:
            return None, None, f"Enter the {LABELS[SHIFT]} (Others alone is not a salary)."
        parts = {SHIFT: total - other_amount, OTHERS_KEY: other_amount}
    else:
        shift_amount, error = _amount(shift, LABELS[SHIFT], required=True)
        if error:
            return None, None, error
        parts = {SHIFT: shift_amount, OTHERS_KEY: other_amount}
        added = shift_amount + other_amount
        if total is not None and added != total:
            return (
                None,
                None,
                (
                    f"{OVERALL_LABEL} {staff.rupees(total)} is not Per-Day Shift Salary {staff.rupees(shift_amount)} + "
                    f"Others {staff.rupees(other_amount)} = {staff.rupees(added)}. Leave it blank to have it added up."
                ),
            )
        total = added
    if total > _MAX:
        return None, None, f"{OVERALL_LABEL} is too large."
    error = validate(total, parts)
    if error:
        return None, None, error
    return total, parts, None


def from_json(value) -> dict[str, Decimal] | None:
    """A stored split (camelCase JSON, either shape) as {component: Decimal}, or None."""
    if not isinstance(value, dict):
        return None
    parts, error = parse(value)
    return None if error else parts


def to_json(parts: dict | None) -> dict | None:
    """{component: Decimal} -> the stored / API shape (camelCase keys, numbers)."""
    if parts is None:
        return None
    return {JSON_KEYS[c]: float(parts[c]) for c in COMPONENTS}


def stored_of(emp) -> dict[str, Decimal] | None:
    return from_json(getattr(emp, "production_split", None))


def recorded(emp) -> bool:
    """Was a split entered for this worker (a valid one, adding up to the rate now)?"""
    rate = getattr(emp, "salary_per_shift", None)
    stored = stored_of(emp)
    return bool(rate and rate > 0 and stored is not None and validate(rate, stored) is None)


def effective_split(emp) -> dict[str, Decimal] | None:
    """The split to SHOW and use: the stored one while it adds up to the rate, else the whole rate as the Per-Day Shift
    Salary; None without a rate."""
    rate = getattr(emp, "salary_per_shift", None)
    if not rate or rate <= 0:
        return None
    stored = stored_of(emp)
    if stored is not None and validate(rate, stored) is None:
        return stored
    return default_split(rate)


def api_json(emp) -> dict | None:
    """The employee API's `productionSplit`: the split in force now ({"shiftSalary", "others", "overall", "recorded"}),
    None without a rate."""
    parts = effective_split(emp)
    if parts is None:
        return None
    return {**to_json(parts), "overall": float(_q(emp.salary_per_shift)), "recorded": recorded(emp)}


def shift_share(emp) -> Decimal:
    """The Per-Day Shift Salary's share of the Overall Shift Salary (1 when nothing is recorded or there is no rate): the
    part of a production worker's pay that PF / ESI are worked out on."""
    parts = effective_split(emp)
    if parts is None:
        return Decimal(1)
    total = parts[SHIFT] + parts[OTHERS_KEY]
    return parts[SHIFT] / total if total > 0 else Decimal(1)


def amounts_for(shifts, parts: dict) -> dict[str, Decimal]:
    """What `shifts` earned shifts pay in each part. Each part is shifts x its rate (to the paisa); the two add up to
    shifts x the Overall Shift Salary exactly: any rounding paisa stays with Others."""
    shifts = Decimal(str(shifts))
    overall = (shifts * (parts[SHIFT] + parts[OTHERS_KEY])).quantize(_TWO)
    shift_amount = (shifts * parts[SHIFT]).quantize(_TWO)
    return {SHIFT: shift_amount, OTHERS_KEY: overall - shift_amount, "overall": overall}


def breakdown_json(shifts, parts: dict) -> dict:
    """The `rateSplit` block a production payroll stores in its breakdown (and payslips / statements read)."""
    paid = amounts_for(shifts, parts)
    return {
        "shiftSalary": float(parts[SHIFT]),
        "others": float(parts[OTHERS_KEY]),
        "overall": float(parts[SHIFT] + parts[OTHERS_KEY]),
        "shiftSalaryAmount": float(paid[SHIFT]),
        "othersAmount": float(paid[OTHERS_KEY]),
    }


def of_breakdown(breakdown) -> dict:
    """The rate split a production payroll / slip was paid with, from its stored breakdown: its `rateSplit` block, or for
    a row worked out before the salary structure existed, the whole rate and gross as Per-Day Shift Salary (0 Others),
    exactly what such a row paid. Keys: shiftSalary, others, overall, shiftSalaryAmount, othersAmount (floats)."""
    b = breakdown if isinstance(breakdown, dict) else {}
    block = b.get("rateSplit")
    if isinstance(block, dict) and "shiftSalary" in block:
        return {
            "shiftSalary": float(block.get("shiftSalary") or 0),
            "others": float(block.get("others") or 0),
            "overall": float(block.get("overall") or 0),
            "shiftSalaryAmount": float(block.get("shiftSalaryAmount") or 0),
            "othersAmount": float(block.get("othersAmount") or 0),
        }
    earnings = b.get("earnings") if isinstance(b.get("earnings"), dict) else {}
    rate = float(earnings.get("salaryPerShift") or b.get("salaryPerShift") or 0)
    gross = float(earnings.get("grossSalary") or 0)
    return {"shiftSalary": rate, "others": 0.0, "overall": rate, "shiftSalaryAmount": gross, "othersAmount": 0.0}
