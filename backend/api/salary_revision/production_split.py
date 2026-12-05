"""The production rate split (owner 2026-12-04): a production worker's rate per shift divided into Basic and the optional
other components, the same eight components and camelCase keys as the staff split (salary_split.py):

    Basic | DA | Retaining Allowance | Other Allowance | Petrol Allowance | HRA | Special Allowance | CA

The rule is simpler than staff's 50% + 50%: Basic is more than zero, every other component is zero or more, and the eight
add up to the rate EXACTLY (whole paise). By default the whole rate is Basic. Descriptive only: production pay keeps
running on the rate per shift. The frontend has the same rules in `frontend/src/lib/production-split.ts`.
"""

from __future__ import annotations

from decimal import Decimal

from .. import salary_split as staff

COMPONENTS = staff.COMPONENTS
JSON_KEYS = staff.JSON_KEYS
LABELS = staff.LABELS
OTHERS = tuple(c for c in COMPONENTS if c != "basic")
ZERO = Decimal("0.00")


def default_split(rate) -> dict[str, Decimal]:
    """The whole rate is Basic."""
    return {c: (Decimal(str(rate)).quantize(Decimal("0.01")) if c == "basic" else ZERO) for c in COMPONENTS}


def validate(rate, parts: dict) -> str | None:
    """None when `parts` is a valid split of `rate`, else the first problem in plain words."""
    total = staff.to_paise(rate)
    for c in COMPONENTS:
        if staff.to_paise(parts[c]) < 0:
            return f"{LABELS[c]} cannot be negative."
    if staff.to_paise(parts["basic"]) <= 0:
        return "Basic must be more than zero."
    added = sum(staff.to_paise(parts[c]) for c in COMPONENTS)
    if added != total:
        return (
            f"The split adds up to {staff.rupees(staff.from_paise(added))} but the rate per shift is "
            f"{staff.rupees(staff.from_paise(total))}; Basic and the other components must add up to the rate exactly."
        )
    return None


def parse(raw) -> tuple[dict[str, Decimal] | None, str | None]:
    """A submitted split (the eight camelCase keys; a missing other component counts as 0, Basic is required)."""
    if not isinstance(raw, dict):
        return None, "The rate split must be an object with Basic and the other components."
    filled = {JSON_KEYS[c]: raw.get(JSON_KEYS[c], 0 if c != "basic" else None) for c in COMPONENTS}
    if filled["basic"] is None:
        return None, "The rate split needs Basic."
    return staff.parse_breakup(filled)


def resolve(rate, submitted, stored) -> tuple[dict[str, Decimal] | None, str | None]:
    """The split to keep for a worker whose rate is `rate`: (parts, error).

    * a submitted split is validated against the rate and used as given;
    * otherwise the stored "others" are kept and Basic takes the rest (refused when they add up to the rate or more);
    * no stored split: the whole rate is Basic.
    """
    if rate is None or Decimal(str(rate)) <= 0:
        return None, ("A rate split needs a rate per shift." if submitted is not None else None)
    if submitted is not None:
        parts, error = parse(submitted)
        if error:
            return None, error
        error = validate(rate, parts)
        return (None, error) if error else (parts, None)
    if not stored:
        return default_split(rate), None
    others = {c: Decimal(str(stored.get(c, 0) or 0)).quantize(Decimal("0.01")) for c in OTHERS}
    basic = Decimal(str(rate)).quantize(Decimal("0.01")) - sum(others.values(), ZERO)
    if basic <= 0:
        return None, (
            f"The other components ({staff.rupees(sum(others.values(), ZERO))}) leave nothing for Basic at a rate of "
            f"{staff.rupees(rate)}: enter the split."
        )
    return {"basic": basic, **others}, None


def from_json(value) -> dict[str, Decimal] | None:
    """A stored split (camelCase JSON) as {component: Decimal}, or None."""
    if not isinstance(value, dict):
        return None
    try:
        return {c: Decimal(str(value.get(JSON_KEYS[c], 0) or 0)).quantize(Decimal("0.01")) for c in COMPONENTS}
    except Exception:
        return None


def to_json(parts: dict | None) -> dict | None:
    """{component: Decimal} -> the stored / API shape (camelCase keys, numbers)."""
    if parts is None:
        return None
    return {JSON_KEYS[c]: float(parts[c]) for c in COMPONENTS}


def stored_of(emp) -> dict[str, Decimal] | None:
    return from_json(getattr(emp, "production_split", None))


def effective_split(emp) -> dict[str, Decimal] | None:
    """The split to SHOW: the stored one while it adds up to the rate, else the whole rate as Basic; None without a rate."""
    rate = getattr(emp, "salary_per_shift", None)
    if not rate or rate <= 0:
        return None
    stored = stored_of(emp)
    if stored is not None and validate(rate, stored) is None:
        return stored
    return default_split(rate)
