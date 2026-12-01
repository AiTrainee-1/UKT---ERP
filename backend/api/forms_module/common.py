"""Small shared pieces of the Forms module: the one refusal type, request body / paging readers, names and dates."""

from __future__ import annotations

from functools import wraps

from django.utils import timezone
from rest_framework.response import Response

DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE = 25, 200
# the answers HR decides on ("same" = the employee confirmed the value on record: nothing to decide)
DECIDABLE = ("added", "modified", "custom")


class FormsError(Exception):
    """A refused step: `message` for the person, `code` for the page, `status` for the response, `extra` for more keys
    (errors: {fieldId: sentence}, retryAfterSeconds ...)."""

    def __init__(self, message: str, code: str = "invalid", status: int = 400, **extra):
        super().__init__(message)
        self.message, self.code, self.status, self.extra = message, code, status, extra


def refusal(exc: FormsError) -> Response:
    body = {"error": exc.message, "code": exc.code, **exc.extra}
    response = Response(body, status=exc.status)
    if exc.status == 429 and exc.extra.get("retryAfterSeconds"):
        response["Retry-After"] = str(exc.extra["retryAfterSeconds"])
    return response


def guarded(fn):
    """Answer a FormsError as {error, code, ...} with its status."""

    @wraps(fn)
    def inner(request, *args, **kwargs):
        try:
            return fn(request, *args, **kwargs)
        except FormsError as exc:
            return refusal(exc)

    return inner


def now():
    return timezone.now()


def iso(value):
    return value.isoformat() if value else None


def hr_name(request) -> str:
    from ..auth import get_hr_display_name

    return get_hr_display_name(request) if request is not None else "System"


def data_of(request) -> dict:
    return request.data if hasattr(request.data, "get") else {}


def page_of(request) -> tuple[int, int]:
    try:
        page = max(1, int(request.query_params.get("page") or 1))
        size = int(request.query_params.get("pageSize") or request.query_params.get("page_size") or DEFAULT_PAGE_SIZE)
    except ValueError:
        raise FormsError("page and pageSize must be numbers.", "invalid")
    return page, max(1, min(MAX_PAGE_SIZE, size))


def paged(items_qs, page: int, size: int, serialize) -> dict:
    total = items_qs.count() if hasattr(items_qs, "count") and not isinstance(items_qs, list) else len(items_qs)
    start = (page - 1) * size
    rows = list(items_qs[start : start + size])
    return {"items": [serialize(r) for r in rows], "total": total, "page": page, "pageSize": size}


def as_bool(value, default: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    if value is None or value == "":
        return default
    return str(value).strip().lower() in ("1", "true", "yes", "on")


def as_ids(value) -> list[int]:
    """[1, 2] from a list of ids / {id} objects / "1,2"; anything else is dropped."""
    if isinstance(value, str):
        value = [v for v in value.split(",") if v.strip()]
    if not isinstance(value, (list, tuple)):
        return []
    out: list[int] = []
    for item in value:
        raw = item.get("id") if isinstance(item, dict) else item
        try:
            n = int(raw)
        except (TypeError, ValueError):
            continue
        if n > 0 and n not in out:
            out.append(n)
    return out


def employee_name(emp) -> str:
    return f"{emp.first_name or ''} {emp.last_name or ''}".strip() or emp.employee_code


def employee_ref(emp, *, photo: bool = False) -> dict:
    """{id, name, code, department, designation, branch, employmentType, phone, photoUrl} of an employee row loaded with
    select_related(department, designation, branch)."""
    out = {
        "id": emp.id,
        "name": employee_name(emp),
        "code": emp.employee_code,
        "department": emp.department.name if emp.department_id and emp.department else None,
        "designation": emp.designation.title if emp.designation_id and emp.designation else None,
        "branch": emp.branch.name if emp.branch_id and emp.branch else None,
        "employmentType": emp.employment_type,
        "phone": emp.phone or None,
        "photoUrl": None,
    }
    if photo:
        from ..employee_photo import photo_link

        out["photoUrl"] = photo_link(emp.id, emp.photo_url)
    return out
