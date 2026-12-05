"""The bonus rules of each category (Settings -> Bonus -> Staff bonus settings / Production bonus settings).

One BonusSettings row per category holds the company's values; a branch may keep its own values for some fields
(BonusBranchOverride, only the fields that differ), exactly as branch settings always worked: a super admin or a login
without a branch edits the company row, a branch login edits its branch's own values. The bonus of an employee follows
the employee's category and branch (rules_for_employee), never the operator's, so the preview, the register and a
regeneration from either login agree.

Staff and production read only their own row: there is no shared value left (the financial-year start month, once one
company value, is per category too), so changing one category can never change the other's figures.

Defaults are the behaviour before the split: 8.33% within 8.33-20%, a 7,000 wage ceiling per payslip, a 21,000 eligibility
limit, a 30-day minimum that is shown but not enforced, an April year, leavers left out, staff counting the payslip's
Basic and production its whole period pay, rounded to the paisa.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

CATEGORIES = ("staff", "production")
CATEGORY_LABEL = {"staff": "Staff", "production": "Production"}

BASES = ("basic", "gross")
ROUNDINGS = ("paise", "rupee", "rupee_up")

_PERCENT = (Decimal("0"), Decimal("100"), 2)
_AMOUNT = (Decimal("0"), Decimal("99999999.99"), 2)


@dataclass(frozen=True)
class Spec:
    """One setting: its model attribute, its kind and what a message calls it."""

    attr: str
    kind: str  # "decimal" | "int" | "bool" | "choice"
    label: str
    limits: tuple[Decimal, Decimal, int] | None = None
    choices: tuple[str, ...] = ()


# API key -> the setting. The same keys for both categories.
FIELDS: dict[str, Spec] = {
    "percent": Spec("percent", "decimal", "Bonus rate", _PERCENT),
    "minPercent": Spec("min_percent", "decimal", "Lowest rate allowed", _PERCENT),
    "maxPercent": Spec("max_percent", "decimal", "Highest rate allowed", _PERCENT),
    "wageCeiling": Spec("wage_ceiling", "decimal", "Wage ceiling", _AMOUNT),
    "eligibilityCeiling": Spec("eligibility_ceiling", "decimal", "Eligibility limit", _AMOUNT),
    "minDaysWorked": Spec("min_days_worked", "int", "Minimum days worked", (Decimal("0"), Decimal("366"), 0)),
    "enforceMinDays": Spec("enforce_min_days", "bool", "Leave out employees below the minimum days"),
    "fyStartMonth": Spec("fy_start_month", "int", "Financial year start month", (Decimal("1"), Decimal("12"), 0)),
    "base": Spec("base", "choice", "Bonus wage base", choices=BASES),
    "includeLeavers": Spec("include_leavers", "bool", "Include employees who left during the year"),
    "rounding": Spec("rounding", "choice", "Rounding", choices=ROUNDINGS),
}
ATTR_KEY = {spec.attr: key for key, spec in FIELDS.items()}

_COMMON = {
    "percent": Decimal("8.33"),
    "min_percent": Decimal("8.33"),
    "max_percent": Decimal("20.00"),
    "wage_ceiling": Decimal("7000.00"),
    "eligibility_ceiling": Decimal("21000.00"),
    "min_days_worked": 30,
    "enforce_min_days": False,
    "fy_start_month": 4,
    "include_leavers": False,
    "rounding": "paise",
}
# Staff count the payslip's Basic, production the whole period pay (which the engine stores in the slip's Basic).
DEFAULTS: dict[str, dict] = {
    "staff": {**_COMMON, "base": "basic"},
    "production": {**_COMMON, "base": "gross"},
}


@dataclass(frozen=True)
class BonusRules:
    category: str
    percent: Decimal
    min_percent: Decimal
    max_percent: Decimal
    wage_ceiling: Decimal
    eligibility_ceiling: Decimal
    min_days_worked: int
    enforce_min_days: bool
    fy_start_month: int
    base: str
    include_leavers: bool
    rounding: str
    branch_id: int | None = None
    # The attributes this branch keeps a value of its own for (empty for the company's rules).
    overridden: frozenset = frozenset()


def check_category(category: str) -> str:
    if category not in CATEGORIES:
        raise ValueError(f"Unknown bonus category {category!r}")
    return category


def category_of(emp) -> str:
    """The bonus category of an employee: production for a production employee, staff for everyone else."""
    return "production" if getattr(emp, "employment_type", None) == "production" else "staff"


# ── reading ──────────────────────────────────────────────────────────────────────────────────────────────────────────


def _coerce(attr: str, value):
    """A stored (JSON) value back to the setting's Python type; None when it is not one (a corrupt value is ignored)."""
    spec = FIELDS[ATTR_KEY[attr]]
    try:
        if spec.kind == "decimal":
            number = Decimal(str(value))
            return number if number.is_finite() else None
        if spec.kind == "int":
            return int(value) if not isinstance(value, bool) else None
        if spec.kind == "bool":
            return value if isinstance(value, bool) else None
        return value if value in spec.choices else None
    except (InvalidOperation, TypeError, ValueError):
        return None


def company_values(category: str) -> dict:
    """{attr: value} of the company's rules for a category: its row, or the defaults when it has none (never inserts)."""
    from ..models import BonusSettings

    check_category(category)
    row = BonusSettings.objects.filter(category=category).first()
    if row is None:
        return dict(DEFAULTS[category])
    values = {attr: getattr(row, attr) for attr in DEFAULTS[category]}
    if values["base"] not in BASES:  # "" = the category's own default
        values["base"] = DEFAULTS[category]["base"]
    return values


def branch_values(category: str, branch_id: int | None) -> dict:
    """{attr: value} a branch keeps for a category (only the valid stored ones)."""
    from ..models import BonusBranchOverride

    if branch_id is None:
        return {}
    row = BonusBranchOverride.objects.filter(category=category, branch_id=branch_id).first()
    out = {}
    for attr, raw in ((row.overrides or {}) if row else {}).items():
        if attr in ATTR_KEY:
            value = _coerce(attr, raw)
            if value is not None:
                out[attr] = value
    return out


def rules_for(category: str, branch_id: int | None = None) -> BonusRules:
    """The rules of a category as a branch's employees get them (the company's, with the branch's own values on top)."""
    values = company_values(category)
    own = branch_values(category, branch_id)
    values.update(own)
    return BonusRules(category=category, branch_id=branch_id, overridden=frozenset(own), **values)


class RulesCache:
    """rules_for, read once per (category, branch) for a whole run over many employees."""

    def __init__(self):
        self._seen: dict[tuple[str, int | None], BonusRules] = {}

    def get(self, category: str, branch_id: int | None) -> BonusRules:
        key = (category, branch_id)
        if key not in self._seen:
            self._seen[key] = rules_for(category, branch_id)
        return self._seen[key]

    def for_employee(self, emp) -> BonusRules:
        return self.get(category_of(emp), getattr(emp, "branch_id", None))


def rules_for_employee(emp) -> BonusRules:
    return rules_for(category_of(emp), getattr(emp, "branch_id", None))


def editor_branch_id(request) -> int | None:
    """Whose values a login edits: None = the company's (a super admin, or a login without a branch), else its branch's."""
    from ..user_settings import get_hr_user, is_universal_editor

    hr_user = get_hr_user(request)
    return None if is_universal_editor(hr_user) else hr_user.branch_id


# ── JSON ─────────────────────────────────────────────────────────────────────────────────────────────────────────────


def _json_value(value):
    if isinstance(value, Decimal):
        return float(value)
    return value


def values_json(values) -> dict:
    """{api key: value} of BonusRules or an {attr: value} dict."""
    get = values.get if isinstance(values, dict) else (lambda attr: getattr(values, attr))
    return {key: _json_value(get(spec.attr)) for key, spec in FIELDS.items()}


def warnings_of(rules: BonusRules) -> list[str]:
    """What HR should know about these rules (never a refusal)."""
    out = []
    if not (rules.min_percent <= rules.percent <= rules.max_percent):
        out.append(
            f"The rate {rules.percent}% is outside the allowed {rules.min_percent}% to {rules.max_percent}%. The bonus "
            "pages still use it."
        )
    if rules.min_percent < Decimal("8.33") or rules.max_percent > Decimal("20"):
        out.append("The allowed rates go beyond the Payment of Bonus Act's 8.33% to 20%.")
    return out


def summary_json(rules: BonusRules) -> dict:
    """The rules as the bonus pages show them (no permission on Settings needed to read them there)."""
    return {
        "category": rules.category,
        **values_json(rules),
        "branchOwn": sorted(ATTR_KEY[a] for a in rules.overridden),
        "warnings": warnings_of(rules),
    }


# ── validation and the audited save ─────────────────────────────────────────────────────────────────────────────────


def _range_message(label: str, low: Decimal, high: Decimal, places: int) -> str:
    if places == 0:
        return f"{label} must be a whole number from {low} to {high}."
    return f"{label} must be between {low} and {high}, with at most {places} decimals."


def clean_value(key: str, raw):
    """(value, None) for a valid value of `key`, or (None, message)."""
    spec = FIELDS[key]
    if spec.kind == "bool":
        if not isinstance(raw, bool):
            return None, f"{spec.label} must be true (on) or false (off)."
        return raw, None
    if spec.kind == "choice":
        if raw not in spec.choices:
            return None, f"{spec.label} must be one of: {', '.join(spec.choices)}."
        return raw, None
    low, high, places = spec.limits
    message = _range_message(spec.label, low, high, places)
    if isinstance(raw, bool) or not isinstance(raw, (int, float, str)) or (isinstance(raw, str) and not raw.strip()):
        return None, message
    if places == 0 and isinstance(raw, float) and not raw.is_integer():
        return None, message
    try:
        number = Decimal(str(raw).strip())
    except InvalidOperation:
        return None, message
    if not number.is_finite() or not (low <= number <= high) or number != number.quantize(Decimal(1).scaleb(-places)):
        return None, message
    if spec.kind == "int":
        return int(number), None
    return number.quantize(Decimal(1).scaleb(-places)), None


def _same(a, b) -> bool:
    if isinstance(a, Decimal) or isinstance(b, Decimal):
        try:
            return Decimal(str(a)) == Decimal(str(b))
        except InvalidOperation:
            return False
    return a == b


def validate(category: str, data, current: BonusRules) -> tuple[dict, list[str]]:
    """({attr: new value} of the keys that change, [problems]) for a save of these keys onto the current rules."""
    if not hasattr(data, "items"):
        return {}, ["Send the settings as an object of {setting: value}."]
    problems = []
    unknown = sorted(k for k in data if k not in FIELDS)
    if unknown:
        problems.append(f"Unknown bonus setting(s): {', '.join(unknown)}.")
    updates = {}
    for key, raw in data.items():
        if key not in FIELDS:
            continue
        value, problem = clean_value(key, raw)
        if problem:
            problems.append(problem)
            continue
        if not _same(getattr(current, FIELDS[key].attr), value):
            updates[FIELDS[key].attr] = value
    if problems:
        return {}, problems
    after = {attr: getattr(current, attr) for attr in DEFAULTS[category]} | updates
    if after["min_percent"] > after["max_percent"]:
        problems.append("The lowest rate allowed cannot be above the highest rate allowed.")
    # The rate must sit in the band, judged only when the rate or the band is changed now (a save of other values never
    # fails because of a rate stored before the band existed).
    band_touched = any(a in updates for a in ("percent", "min_percent", "max_percent"))
    if band_touched and not (after["min_percent"] <= after["percent"] <= after["max_percent"]):
        problems.append(
            f"The bonus rate must be between the lowest ({after['min_percent']}%) and the highest "
            f"({after['max_percent']}%) rate allowed. Change the allowed rates first if this one is intended."
        )
    return updates, problems


def save(category: str, branch_id: int | None, updates: dict, by: str) -> BonusRules:
    """Store the changes: on the company row, or as the branch's own values (only those that differ from the company's;
    a value set back to the company's stops being the branch's own and follows the company again)."""
    from django.db import transaction

    from ..models import BonusBranchOverride, BonusSettings

    with transaction.atomic():
        if branch_id is None:
            row = BonusSettings.objects.select_for_update().filter(category=category).first()
            if row is None:
                row = BonusSettings(category=category, **DEFAULTS[category])
            for attr, value in updates.items():
                setattr(row, attr, value)
            row.updated_by = by
            row.save()
        else:
            company = company_values(category)
            row, _ = BonusBranchOverride.objects.select_for_update().get_or_create(
                category=category, branch_id=branch_id, defaults={"overrides": {}}
            )
            own = {attr: value for attr, value in (row.overrides or {}).items() if attr in ATTR_KEY}
            for attr, value in updates.items():
                if _same(company[attr], value):
                    own.pop(attr, None)
                else:
                    own[attr] = str(value) if isinstance(value, Decimal) else value
            row.overrides = own
            row.updated_by = by
            row.save()
    return rules_for(category, branch_id)
