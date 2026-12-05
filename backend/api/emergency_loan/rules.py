"""The Emergency Term Loan rules (owner 2026-12-05), set by HR in Settings -> Loan & Advance -> Emergency Term Loan. Kept
apart from the Salary Advance / Term Loan rules (advance_rules.py): changing one never changes the other.

Fixed by the owner's brief, never a setting:
  * HR alone records one, for an employee (no request from the mobile app or the Employee Web App);
  * no limit on the amount;
  * repaid in monthly EMIs over at most 12 months, the tenure chosen by HR; EMI = amount / tenure;
  * staff employees only (a monthly salary to deduct from; like the Term Loan, production workers are not covered now);
  * the Normal Method only: HR approves it and forwards it to the MD / Auditor / Accounts by hand, no Automation workflow.

Settings (defaults):
  max_tenure_months   12   the longest tenure HR may choose (1-12)
  min_amount          0    the smallest amount, 0 = no minimum (there is never a maximum)
  first_deduction     next the first EMI's month: "next" = the month after the issue date, "same" = the issue month
  emi_rounding        rupee "rupee" = amount / tenure rounded UP to whole rupees (the last EMI smaller), "paise" = to the
                           paisa (the last EMI takes the rounding difference)
  one_open            on   one waiting or active Emergency Term Loan per employee at a time
  min_service_months  0    completed months of service on the issue date (0 = none)
"""

from __future__ import annotations

from dataclasses import dataclass

ABSOLUTE_MAX_MONTHS = 12
LIMITS = {
    "max_tenure_months": (1, ABSOLUTE_MAX_MONTHS),
    "min_amount": (0, 10_00_00_000),
    "min_service_months": (0, 120),
}
CHOICES = {
    "first_deduction": ("next", "same"),
    "emi_rounding": ("rupee", "paise"),
}


class RulesError(ValueError):
    def __init__(self, message: str, field: str):
        super().__init__(message)
        self.message = message
        self.field = field


@dataclass(frozen=True)
class Rules:
    max_tenure_months: int = 12
    min_amount: int = 0
    first_deduction: str = "next"
    emi_rounding: str = "rupee"
    one_open: bool = True
    min_service_months: int = 0

    def to_json(self) -> dict:
        return {
            "maxTenureMonths": self.max_tenure_months,
            "absoluteMaxMonths": ABSOLUTE_MAX_MONTHS,
            "minAmount": self.min_amount,
            "firstDeduction": self.first_deduction,
            "emiRounding": self.emi_rounding,
            "oneOpenAtATime": self.one_open,
            "minServiceMonths": self.min_service_months,
            "staffOnly": True,
            "summary": summary(self),
        }


DEFAULT = Rules()
FIELDS = tuple(Rules.__dataclass_fields__)
JSON_KEYS = {
    "max_tenure_months": "maxTenureMonths",
    "min_amount": "minAmount",
    "first_deduction": "firstDeduction",
    "emi_rounding": "emiRounding",
    "one_open": "oneOpenAtATime",
    "min_service_months": "minServiceMonths",
}


def rules() -> Rules:
    """The rules in force; the defaults while there is no settings row. Reads the database: never call it at import."""
    from ..models import EmergencyLoanSettings

    row = EmergencyLoanSettings.objects.order_by("id").values(*FIELDS).first()
    return Rules(**row) if row else DEFAULT


def summary(r: Rules) -> str:
    """One line for the page: "any amount, 1 to 12 monthly EMIs, staff only, first EMI the month after the issue date"."""
    amount = f"from ₹{r.min_amount:,}" if r.min_amount else "any amount"
    months = "1 monthly EMI" if r.max_tenure_months == 1 else f"1 to {r.max_tenure_months} monthly EMIs"
    first = "the month after the issue date" if r.first_deduction == "next" else "the issue date's month"
    parts = [amount, months, f"first EMI {first}", "staff only"]
    if r.one_open:
        parts.append("one open loan per employee")
    if r.min_service_months:
        parts.append(f"after {r.min_service_months} months of service")
    return ", ".join(parts)


def clean(data: dict, current: Rules) -> dict:
    """{model field: value} for the rules a PUT changes (camelCase keys, JSON_KEYS); RulesError on a bad value."""
    out: dict = {}
    for field, key in JSON_KEYS.items():
        if key not in data or data.get(key) is None:
            continue
        raw = data.get(key)
        default = getattr(DEFAULT, field)
        if isinstance(default, bool):
            if not isinstance(raw, bool):
                raise RulesError("Choose on or off.", key)
            out[field] = raw
        elif field in CHOICES:
            if raw not in CHOICES[field]:
                raise RulesError(f"Choose one of: {', '.join(CHOICES[field])}.", key)
            out[field] = raw
        else:
            try:
                value = int(str(raw).strip()) if not isinstance(raw, bool) else None
            except ValueError:
                value = None
            low, high = LIMITS[field]
            if value is None or not low <= value <= high:
                raise RulesError(f"Enter a whole number from {low:,} to {high:,}.", key)
            out[field] = value
    # nothing to cross-check today; build the merged rules so a later combined rule has one place to go
    Rules(**{**{f: getattr(current, f) for f in FIELDS}, **out})
    return out
