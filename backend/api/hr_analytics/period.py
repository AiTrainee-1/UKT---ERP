"""The filters of the Analytics pages: which employees (type, department, one employee, a search) over which dates, and
who of them has records in those dates (the pages list nobody else, owner 2026-12-04)."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta

from django.db.models import Q

from ..clock import ist_today

TYPES = ("staff", "production")
MAX_DAYS = 366
# The month picker goes no further back (the HRMS holds nothing older).
FIRST_YEAR = 2015
DAYS_PER_MONTH = 30.44


class FilterError(ValueError):
    """A parameter the page sent that cannot be used; the message is shown as is."""


@dataclass(frozen=True)
class Filters:
    type: str
    start: date
    end: date
    department_id: int | None = None
    employee_id: int | None = None
    q: str = ""
    overrides: dict[str, float] = field(default_factory=dict)

    @property
    def days(self) -> int:
        return (self.end - self.start).days + 1

    @property
    def months(self) -> float:
        return self.days / DAYS_PER_MONTH

    def dates(self):
        d = self.start
        while d <= self.end:
            yield d
            d += timedelta(days=1)

    def period_json(self) -> dict:
        same_year = self.start.year == self.end.year
        first = f"{self.start.day} {self.start:%b}" + ("" if same_year else f" {self.start.year}")
        label = f"{first} - {self.end.day} {self.end:%b} {self.end.year}"
        if self.start == self.end:
            label = f"{self.end.day} {self.end:%b} {self.end.year}"
        return {
            "from": self.start.isoformat(),
            "to": self.end.isoformat(),
            "days": self.days,
            "months": round(self.months, 2),
            "label": label,
        }


def _date(value: str | None, name: str) -> date | None:
    if not value:
        return None
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError as exc:
        raise FilterError(f"{name} must be a date (YYYY-MM-DD)") from exc


def _int(value, name: str) -> int | None:
    if value in (None, "", "all"):
        return None
    try:
        return int(value)
    except (TypeError, ValueError) as exc:
        raise FilterError(f"{name} must be a number") from exc


def parse(params, *, need_type: bool = True) -> Filters:
    """The page's query string as Filters. Default period: this month, the 1st to today; `to` never goes past today."""
    kind = (params.get("type") or "").strip().lower()
    if kind not in TYPES:
        if need_type or kind:
            raise FilterError("type must be staff or production")
        kind = "staff"
    today = ist_today()
    end = _date(params.get("to"), "to") or today
    end = min(end, today)
    start = _date(params.get("from"), "from") or end.replace(day=1)
    if start > end:
        raise FilterError("The period ends before it starts.")
    if (end - start).days + 1 > MAX_DAYS:
        raise FilterError(f"Choose a period of at most {MAX_DAYS} days.")
    overrides: dict[str, float] = {}
    for key, value in params.items():
        if key.startswith("t_") and value not in (None, ""):
            try:
                number = float(value)
            except (TypeError, ValueError) as exc:
                raise FilterError(f"{key} must be a number") from exc
            if number <= 0:
                raise FilterError(f"{key} must be more than 0")
            overrides[key[2:]] = number
    return Filters(
        type=kind,
        start=start,
        end=end,
        department_id=_int(params.get("departmentId"), "departmentId"),
        employee_id=_int(params.get("employeeId"), "employeeId"),
        q=" ".join(str(params.get("q") or "").split())[:100],
        overrides=overrides,
    )


# A day record that shows the employee was there, or was meant to be away: worked (present, half a shift, punches, the
# production shifts earned) or on approved leave. A bare "absent" or "holiday" row is not one: the attendance engine writes
# those for everyone on the roster whenever it computes a month, also for days before someone joined or after they left.
REAL_RECORD = (
    Q(status__in=("present", "half_shift", "on_leave"))
    | Q(total_punches__gt=0)
    | Q(first_punch__isnull=False)
    | Q(shifts_earned__gt=0)
)


def base_scope(f: Filters, request, *, department: bool = True):
    """Every employee of the page's type the caller may see (their branch only, for a branch-scoped login), whatever their
    status today, narrowed by the department. Who of them the page lists is decided by their records (with_records)."""
    from ..branch_scope import scope_to_branch
    from ..models import Employee

    qs = scope_to_branch(Employee.objects.filter(employment_type=f.type), request, field="branch_id")
    if department and f.department_id:
        qs = qs.filter(department_id=f.department_id)
    return qs


def with_records(f: Filters, qs) -> set[int]:
    """The ids of `qs` with a record in the period (owner 2026-12-04: a month shows ONLY the employees who have records in
    it): a real attendance day (REAL_RECORD) or a punch on a day of the period. Someone who joined later, left earlier, is
    inactive now and had nothing then, or simply has no data, is not listed; someone who joined in the middle of the
    period and worked is, and so is someone who has left since, for the period they worked in."""
    from ..models import AttendanceDayRecord, AttendanceLog

    days = AttendanceDayRecord.objects.filter(employee__in=qs, date__range=(f.start, f.end)).filter(REAL_RECORD)
    punches = AttendanceLog.objects.filter(employee__in=qs, date__range=(f.start, f.end))
    return set(days.values_list("employee_id", flat=True).distinct()) | set(
        punches.values_list("employee_id", flat=True).distinct()
    )


def narrow(f: Filters, qs, *, use_search: bool = True):
    """`qs` narrowed by one employee and the search (every word must match the name, code, designation or department)."""
    if f.employee_id:
        qs = qs.filter(pk=f.employee_id)
    if use_search and f.q:
        for word in f.q.split():
            qs = qs.filter(
                Q(first_name__icontains=word)
                | Q(last_name__icontains=word)
                | Q(employee_code__icontains=word)
                | Q(designation__title__icontains=word)
                | Q(department__name__icontains=word)
            )
    return qs.select_related("department", "designation", "branch").defer("photo_url")


def employee_scope(f: Filters, request, *, use_search: bool = True, ids: set[int] | None = None):
    """The employees the page lists: the type's employees the caller may see WITH RECORDS IN THE PERIOD (with_records,
    or the `ids` already worked out from base_scope), narrowed by department, one employee and the search."""
    base = base_scope(f, request)
    return narrow(f, base.filter(pk__in=with_records(f, base) if ids is None else ids), use_search=use_search)


def months_with_records(kind: str, qs, year: int) -> dict[int, int]:
    """{month 1-12: employees of `qs` with a record in it} for one year (the month picker's counts): the same rule as
    with_records, per calendar month, in two queries."""
    from django.db.models.functions import ExtractMonth

    from ..models import AttendanceDayRecord, AttendanceLog

    first, last = date(year, 1, 1), date(year, 12, 31)
    seen: dict[int, set[int]] = {}
    for model, real in ((AttendanceDayRecord, REAL_RECORD), (AttendanceLog, Q())):
        rows = (
            model.objects.filter(employee__in=qs, date__range=(first, last))
            .filter(real)
            .annotate(m=ExtractMonth("date"))
            .values_list("m", "employee_id")
            .distinct()
        )
        for month, emp_id in rows:
            seen.setdefault(month, set()).add(emp_id)
    return {m: len(seen.get(m, ())) for m in range(1, 13)}


def parse_month_query(params) -> tuple[str, int]:
    """The month picker's query: type (staff | production) and year (default this year, 2015 to this year)."""
    kind = (params.get("type") or "").strip().lower()
    if kind not in TYPES:
        raise FilterError("type must be staff or production")
    this_year = ist_today().year
    year = _int(params.get("year"), "year") or this_year
    if not FIRST_YEAR <= year <= this_year:
        raise FilterError(f"year must be between {FIRST_YEAR} and {this_year}")
    return kind, year
