"""Production Tiffin Allowance (owner 2026-12-05).

A production worker earns a fixed amount (Rs 30 when it was added) for every day of a payroll row whose earned shifts reach
the minimum (2.00 shifts: a day worker who stays on into the night). The rule lives on Settings -> Production Payroll ->
Tiffin Allowance (PayrollSettings.prod_tiffin on the company row; NULL = DEFAULT below):

    enabled        on / off
    minShifts      the least shifts a day must earn (0.25 .. 3.00; a production day earns at most 3)
    amountPerDay   the allowance for each such day (Rs)
    categories     the pay categories it applies to: weekly / biweekly / monthly (a row stamped "unassigned" never earns it)

How it is paid (payroll_views._generate_production_payroll): the engine judges every day the row PAYS (the same days and
shifts as the wages: a day still in progress earns nothing, days another payroll already paid are not in the row) and stores

    Payroll.tiffin_allowance      the amount, added to the NET (outside the gross, so PF / ESI / bonus stay on the wages)
    SalarySlip.allowances         the same amount (the slip's "allowances" earning)
    breakdown["tiffin"]           the rule used, the eligible dates and the amount; each day carries its own "tiffin"

A row is worked out from its own days only, so a day can never be paid twice (Weekly is the single source of truth; the
BiWeekly / Monthly windows add up the weekly rows). A finalized or paid week is never generated again, so a later change of
the rule never touches it; a draft follows the rule saved when it is generated (again). The Tiffin Allowance tab
(production_tiffin_views.py) lists each worker's days, what the rule gives today and what the payroll holds.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

CATEGORIES = ("weekly", "biweekly", "monthly")
CATEGORY_LABELS = {"weekly": "Weekly", "biweekly": "BiWeekly", "monthly": "Monthly", "unassigned": "Unassigned"}
DEFAULT = {"enabled": True, "minShifts": "2.00", "amountPerDay": "30.00", "categories": list(CATEGORIES)}
MIN_SHIFTS_FLOOR = Decimal("0.25")
MAX_SHIFTS = Decimal("3.00")  # a production day earns at most 3 shifts
MAX_AMOUNT = Decimal("10000.00")
CENT = Decimal("0.01")
ZERO = Decimal("0")


class TiffinRuleError(ValueError):
    """A Tiffin Allowance rule that cannot be saved: the message says why, in plain words."""


def _dec(value, default: Decimal = ZERO) -> Decimal:
    try:
        return Decimal(str(value)) if value is not None and value != "" else default
    except (InvalidOperation, TypeError, ValueError):
        return default


def money(value) -> Decimal:
    return _dec(value).quantize(CENT, rounding=ROUND_HALF_UP)


@dataclass(frozen=True)
class TiffinRule:
    enabled: bool
    min_shifts: Decimal
    amount_per_day: Decimal
    categories: tuple[str, ...]
    updated_at: str | None = None
    updated_by: str | None = None
    is_default: bool = False

    # ── reading ──

    @classmethod
    def from_stored(cls, raw) -> "TiffinRule":
        """The rule a stored value says (anything missing or broken falls back to DEFAULT's value for that key)."""
        if not isinstance(raw, dict):
            return cls._of(DEFAULT, is_default=True)
        return cls._of({**DEFAULT, **raw}, updated_at=raw.get("updatedAt"), updated_by=raw.get("updatedBy"))

    @classmethod
    def _of(cls, data: dict, *, updated_at=None, updated_by=None, is_default=False) -> "TiffinRule":
        min_shifts = money(_dec(data.get("minShifts"), Decimal(DEFAULT["minShifts"])))
        if not (MIN_SHIFTS_FLOOR <= min_shifts <= MAX_SHIFTS):
            min_shifts = Decimal(DEFAULT["minShifts"])
        amount = money(_dec(data.get("amountPerDay"), Decimal(DEFAULT["amountPerDay"])))
        if not (ZERO < amount <= MAX_AMOUNT):
            amount = Decimal(DEFAULT["amountPerDay"])
        raw_categories = data.get("categories")
        if not isinstance(raw_categories, (list, tuple)):
            raw_categories = DEFAULT["categories"]
        categories = tuple(c for c in CATEGORIES if c in raw_categories)
        return cls(
            enabled=bool(data.get("enabled")),
            min_shifts=min_shifts,
            amount_per_day=amount,
            categories=categories,
            updated_at=updated_at,
            updated_by=updated_by,
            is_default=is_default,
        )

    @classmethod
    def current(cls) -> "TiffinRule":
        """The saved rule (the company row; a branch never has its own)."""
        from .models import PayrollSettings

        raw = PayrollSettings.objects.filter(pk=1).values_list("prod_tiffin", flat=True).first()
        return cls.from_stored(raw)

    # ── judging ──

    def applies_to(self, category: str | None) -> bool:
        return self.enabled and category in self.categories

    def day_earns(self, shifts) -> bool:
        return _dec(shifts) >= self.min_shifts

    def work_out(self, days: list[dict], category: str | None) -> "TiffinResult":
        """The allowance of a payroll row from its breakdown days ({date, shiftsEarned, inProgress}): every day that is
        not still in progress and earned at least min_shifts, when the rule is on and covers the row's pay category."""
        applicable = self.applies_to(category)
        dates = []
        if applicable:
            for day in days or []:
                if day.get("inProgress"):
                    continue
                if self.day_earns(day.get("shiftsEarned")):
                    dates.append(str(day.get("date")))
        amount = money(self.amount_per_day * len(dates))
        return TiffinResult(rule=self, category=category, applicable=applicable, dates=dates, amount=amount)

    # ── writing ──

    def json(self) -> dict:
        return {
            "enabled": self.enabled,
            "minShifts": float(self.min_shifts),
            "amountPerDay": float(self.amount_per_day),
            "categories": list(self.categories),
            "updatedAt": self.updated_at,
            "updatedBy": self.updated_by,
            "isDefault": self.is_default,
        }

    def stored(self) -> dict:
        return {
            "enabled": self.enabled,
            "minShifts": str(self.min_shifts),
            "amountPerDay": str(self.amount_per_day),
            "categories": list(self.categories),
            "updatedAt": self.updated_at,
            "updatedBy": self.updated_by,
        }


@dataclass
class TiffinResult:
    rule: TiffinRule
    category: str | None
    applicable: bool
    dates: list[str] = field(default_factory=list)
    amount: Decimal = ZERO

    @property
    def days(self) -> int:
        return len(self.dates)

    def json(self) -> dict:
        """The breakdown's "tiffin" block: the rule the row was worked out with, the days that earned it and the amount."""
        return {
            "enabled": self.rule.enabled,
            "applicable": self.applicable,
            "category": self.category,
            "minShifts": float(self.rule.min_shifts),
            "amountPerDay": float(self.rule.amount_per_day),
            "eligibleDays": self.days,
            "eligibleDates": list(self.dates),
            "amount": float(self.amount),
        }


def mark_days(days: list[dict], result: TiffinResult) -> None:
    """Each breakdown day carries what it earned (0 or the rate), so the day-by-day views need no rule of their own."""
    eligible = set(result.dates)
    rate = float(result.rule.amount_per_day)
    for day in days:
        day["tiffin"] = rate if str(day.get("date")) in eligible else 0.0


def parse_rule(data: dict, before: TiffinRule) -> TiffinRule:
    """The rule a save asks for (keys left out keep their saved value). Raises TiffinRuleError with the reason."""
    if not isinstance(data, dict):
        raise TiffinRuleError("Send the Tiffin Allowance settings as an object.")
    enabled = before.enabled
    if "enabled" in data:
        if not isinstance(data["enabled"], bool):
            raise TiffinRuleError("Turn the Tiffin Allowance on or off (true or false).")
        enabled = data["enabled"]
    min_shifts = before.min_shifts
    if "minShifts" in data:
        raw = _dec(data["minShifts"], Decimal("-1"))
        if raw != raw.quantize(CENT):
            raise TiffinRuleError("The minimum shifts can have at most 2 decimals (for example 2 or 2.50).")
        if not (MIN_SHIFTS_FLOOR <= raw <= MAX_SHIFTS):
            raise TiffinRuleError(
                "The minimum shifts must be between 0.25 and 3.00 (a production day earns at most 3)."
            )
        min_shifts = raw.quantize(CENT)
    amount = before.amount_per_day
    if "amountPerDay" in data:
        raw = _dec(data["amountPerDay"], Decimal("-1"))
        if raw != raw.quantize(CENT):
            raise TiffinRuleError("The amount per day can have at most 2 decimals.")
        if not (ZERO < raw <= MAX_AMOUNT):
            raise TiffinRuleError("The amount per day must be more than Rs 0 and at most Rs 10,000.")
        amount = raw.quantize(CENT)
    categories = before.categories
    if "categories" in data:
        raw = data["categories"]
        if not isinstance(raw, (list, tuple)) or any(c not in CATEGORIES for c in raw):
            raise TiffinRuleError("Pay categories must be weekly, biweekly and / or monthly.")
        categories = tuple(c for c in CATEGORIES if c in raw)
    if enabled and not categories:
        raise TiffinRuleError("Choose at least one pay category, or turn the Tiffin Allowance off.")
    return TiffinRule(enabled=enabled, min_shifts=min_shifts, amount_per_day=amount, categories=categories)


def save_rule(rule: TiffinRule, actor: str, when) -> TiffinRule:
    """Store the rule on the company row (only that key). Payroll already generated is not touched: a draft follows the new
    rule when it is generated again, a finalized or paid week keeps what it paid."""
    from .models import PayrollSettings

    PayrollSettings.get()  # the company row exists
    saved = TiffinRule(
        enabled=rule.enabled,
        min_shifts=rule.min_shifts,
        amount_per_day=rule.amount_per_day,
        categories=rule.categories,
        updated_at=when.isoformat(),
        updated_by=actor,
    )
    PayrollSettings.objects.filter(pk=1).update(prod_tiffin=saved.stored())
    return saved


def describe(rule: TiffinRule) -> str:
    """One line for the audit log and the page: "On: Rs 30.00 a day with 2.00 shifts or more (Weekly, BiWeekly, Monthly)"."""
    if not rule.enabled:
        return "Off"
    cats = ", ".join(CATEGORY_LABELS[c] for c in rule.categories)
    return f"On: Rs {rule.amount_per_day} a day with {rule.min_shifts} shifts or more ({cats})"


def stored_block(breakdown: dict | None) -> dict | None:
    block = (breakdown or {}).get("tiffin")
    return block if isinstance(block, dict) else None


def row_category(payroll) -> str | None:
    """The pay category a production row is paid under: its stamp (weekly grid), else its cycle (older / missed rows)."""
    return getattr(payroll, "pay_category", None) or getattr(payroll, "pay_cycle", None)


def period_days(start: date, end: date) -> list[date]:
    from datetime import timedelta

    return [start + timedelta(days=i) for i in range((end - start).days + 1)]
