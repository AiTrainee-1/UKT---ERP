"""Small shared helpers of Recruitment & Workforce: reading the request body, refusals, the salary rule, branch scope,
paging and dates. Every refusal is an HrAutomationError (the engine's one refusal type); views answer it as
{error, code, field?, errors?: {field: sentence}, ...} with its status."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal, InvalidOperation

from django.utils import timezone
from rest_framework.response import Response

from ..auth import get_hr_display_name
from ..branch_scope import get_branch_scope
from ..hr_automation import variables
from ..hr_automation.errors import HrAutomationError

TEXT_MAX = 200
LONG_MAX = 20000
DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE = 25, 200


def now():
    return timezone.now()


def hr_name(request) -> str:
    return get_hr_display_name(request) if request is not None else "System"


def refusal(exc: HrAutomationError) -> Response:
    body = {"error": exc.message, "code": exc.code, **exc.extra}
    if exc.extra.get("field"):
        body.setdefault("errors", {exc.extra["field"]: exc.message})
    return Response(body, status=exc.status)


def data_of(request) -> dict:
    return request.data if hasattr(request.data, "get") else {}


def salary_visible(request) -> bool:
    """The engine's salary rule (variables.salary_visible): the profile's salary switch AND Salary or Payroll access. No
    request (a system step): yes."""
    return variables.salary_visible(request)


def can(request, key: str, level: str = "edit") -> bool:
    """May the HR login do `level` (edit / view) on permission key `key`? No request (a system step): yes."""
    if request is None:
        return True
    from ..reporting.access import permission_level

    have = permission_level(request, key)
    return have == "edit" if level == "edit" else have in ("view", "edit")


def scope(request):
    """The branch a login is held to (None = every branch)."""
    return get_branch_scope(request) if request is not None else None


def iso(value):
    return value.isoformat() if value else None


def num(value):
    """A Decimal / number for JSON (None stays None; whole numbers as int)."""
    if value is None:
        return None
    f = float(value)
    return int(f) if f.is_integer() else round(f, 2)


def page_of(request) -> tuple[int, int]:
    try:
        page = max(1, int(request.query_params.get("page") or 1))
        size = max(1, min(MAX_PAGE_SIZE, int(request.query_params.get("pageSize") or DEFAULT_PAGE_SIZE)))
    except ValueError:
        raise HrAutomationError("page and pageSize must be numbers.", "invalid")
    return page, size


def param_id(request, key: str):
    raw = request.query_params.get(key)
    if raw in (None, ""):
        return None
    try:
        return int(raw)
    except ValueError:
        raise HrAutomationError(f"{key} must be a number.", key, field=key)


def to_id(value):
    try:
        return int(str(value).strip()) if value not in (None, "") else None
    except (TypeError, ValueError):
        return None


# ─────────────────────────── reading a body ───────────────────────────


def text(data, key, *, required=False, label=None, limit=TEXT_MAX, alias=None) -> str:
    raw = data.get(key) if key in data or alias is None else data.get(alias)
    value = str(raw or "").replace("\r\n", "\n").strip()
    if required and not value:
        raise HrAutomationError(f"{label or key} is required.", key, field=key)
    if len(value) > limit:
        raise HrAutomationError(f"{label or key} must be at most {limit} characters.", key, field=key)
    return value


def integer(data, key, lo, hi, *, label=None, default=None, required=False):
    raw = data.get(key)
    if raw in (None, ""):
        if required:
            raise HrAutomationError(f"{label or key} is required.", key, field=key)
        return default
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        value = lo - 1
    if not lo <= value <= hi:
        raise HrAutomationError(f"{label or key} must be a whole number from {lo} to {hi}.", key, field=key)
    return value


def decimal(data, key, lo, hi, *, label=None, places=2):
    raw = data.get(key)
    if raw in (None, ""):
        return None
    try:
        value = Decimal(str(raw).replace(",", "").strip())
    except (InvalidOperation, ValueError):
        raise HrAutomationError(f"{label or key} must be a number.", key, field=key)
    if not value.is_finite() or not Decimal(lo) <= value <= Decimal(hi):
        raise HrAutomationError(f"{label or key} must be between {lo} and {hi}.", key, field=key)
    return value.quantize(Decimal(1).scaleb(-places))


def flag(value, key) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, int) and value in (0, 1):
        return bool(value)
    if isinstance(value, str) and value.strip().lower() in ("true", "false", "1", "0", "yes", "no", "on", "off"):
        return value.strip().lower() in ("true", "1", "yes", "on")
    raise HrAutomationError(f"{key} must be true or false.", key, field=key)


def parse_date(value) -> date | None:
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    return date.fromisoformat(str(value).strip()[:10])


def day(data, key, *, label=None, required=False):
    try:
        value = parse_date(data.get(key))
    except ValueError:
        raise HrAutomationError(f"{label or key} must be a date like 2026-12-01.", key, field=key)
    if required and value is None:
        raise HrAutomationError(f"{label or key} is required.", key, field=key)
    return value


def choice(data, key, allowed, *, default=None, label=None) -> str:
    value = str(data.get(key) or "").strip() or (default or "")
    if value not in allowed:
        raise HrAutomationError(
            f"{label or key} must be one of: {', '.join(allowed)}.", key, field=key, allowed=list(allowed)
        )
    return value


def string_list(data, key, *, limit=40, item_max=80) -> list[str]:
    """A list of short strings (a JSON list, or a comma separated string from a form). Duplicates (case-blind) dropped."""
    raw = data.get(key)
    if raw in (None, ""):
        return []
    if hasattr(data, "getlist") and not isinstance(raw, (list, tuple)):
        many = data.getlist(key)
        raw = many if len(many) > 1 else raw
    items = raw if isinstance(raw, (list, tuple)) else str(raw).split(",")
    out: list[str] = []
    seen: set[str] = set()
    for item in items:
        value = str(item or "").strip()
        if not value or value.lower() in seen:
            continue
        if len(value) > item_max:
            raise HrAutomationError(f"Each entry of {key} must be at most {item_max} characters.", key, field=key)
        seen.add(value.lower())
        out.append(value)
    if len(out) > limit:
        raise HrAutomationError(f"{key} may hold at most {limit} entries.", key, field=key)
    return out


def check_range(low, high, key_low: str, label: str) -> None:
    if low is not None and high is not None and low > high:
        raise HrAutomationError(f"The minimum {label} is above the maximum.", key_low, field=key_low)


def ref_brief(obj, name_attr="name") -> dict | None:
    if obj is None:
        return None
    return {"id": obj.pk, name_attr: getattr(obj, name_attr)}
