"""Reading the Company Vehicle module: the refusal type, input parsing, branch scope, the time rules (a trip's computed
status, overdue, the window a trip blocks) and a vehicle's availability. No writes here (services.py writes)."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation

from django.db.models import Q
from django.utils import timezone
from django.utils.dateparse import parse_date, parse_datetime

from ..branch_scope import get_branch_scope
from ..clock import FACTORY_TZ, ist_today
from . import constants as C


class VehicleError(Exception):
    """A refused step: `message` for the person, `code` for the page, `status` for the response, `extra` for more keys.
    Views answer it as {"error": message, "code": code, ...extra}."""

    def __init__(self, message: str, code: str = "invalid", status: int = 400, **extra):
        super().__init__(message)
        self.message, self.code, self.status, self.extra = message, code, status, extra


def not_found(what: str = "Vehicle") -> VehicleError:
    return VehicleError(f"{what} not found.", "not_found", 404)


# ─────────────────────────── time ───────────────────────────


def now() -> datetime:
    return timezone.now()


def today() -> date:
    return ist_today()


def iso(value):
    """An aware datetime as ISO in IST (+05:30); a date as YYYY-MM-DD; None stays None."""
    if value is None:
        return None
    if isinstance(value, datetime):
        if timezone.is_naive(value):
            value = value.replace(tzinfo=FACTORY_TZ)
        return value.astimezone(FACTORY_TZ).isoformat()
    return value.isoformat()


def day_bounds(day: date) -> tuple[datetime, datetime]:
    """[00:00, next day 00:00) of a factory day, as aware datetimes."""
    start = datetime.combine(day, time.min, tzinfo=FACTORY_TZ)
    return start, start + timedelta(days=1)


def ist_date(value: datetime) -> date:
    return value.astimezone(FACTORY_TZ).date()


# ─────────────────────────── input ───────────────────────────


def _blank(value) -> bool:
    return value is None or (isinstance(value, str) and value.strip() == "")


def text(data, key: str, default: str = "", limit: int = 2000) -> str:
    value = data.get(key, default)
    if value is None:
        return ""
    return str(value).strip()[:limit]


def parse_dt(value, label: str, *, required: bool = True) -> datetime | None:
    """An ISO date-time. One without an offset is factory time (IST)."""
    if _blank(value):
        if required:
            raise VehicleError(f"{label} is required.", "invalid")
        return None
    if isinstance(value, datetime):
        dt = value
    else:
        try:
            dt = parse_datetime(str(value).strip())
        except ValueError:
            dt = None
    if dt is None:
        raise VehicleError(f"{label} is not a valid date and time.", "invalid")
    if timezone.is_naive(dt):
        dt = dt.replace(tzinfo=FACTORY_TZ)
    return dt


def parse_day(value, label: str, *, required: bool = False) -> date | None:
    if _blank(value):
        if required:
            raise VehicleError(f"{label} is required.", "invalid")
        return None
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    try:
        d = parse_date(str(value).strip()[:10])
    except ValueError:
        d = None
    if d is None:
        raise VehicleError(f"{label} is not a valid date (YYYY-MM-DD).", "invalid")
    return d


def parse_int(value, label: str, *, minimum: int | None = 0, maximum: int | None = None) -> int | None:
    if _blank(value):
        return None
    if isinstance(value, bool) or (isinstance(value, float) and not value.is_integer()):
        raise VehicleError(f"{label} must be a whole number.", "invalid")
    try:
        n = int(value) if isinstance(value, (int, float)) else int(str(value).strip())
    except (TypeError, ValueError):
        raise VehicleError(f"{label} must be a whole number.", "invalid")
    if minimum is not None and n < minimum:
        raise VehicleError(f"{label} must be at least {minimum}.", "invalid")
    if maximum is not None and n > maximum:
        raise VehicleError(f"{label} must be at most {maximum}.", "invalid")
    return n


def parse_money(value, label: str) -> Decimal | None:
    if _blank(value):
        return None
    try:
        amount = Decimal(str(value).strip().replace(",", ""))
    except (InvalidOperation, ValueError):
        raise VehicleError(f"{label} must be an amount.", "invalid")
    if not amount.is_finite() or amount < 0:
        raise VehicleError(f"{label} must be zero or more.", "invalid")
    if amount >= Decimal("10000000000"):
        raise VehicleError(f"{label} is too large.", "invalid")
    return amount.quantize(Decimal("0.01"))


def parse_bool(value, default: bool = False) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in ("1", "true", "yes", "on")


def query_int(request, key: str) -> int | None:
    value = request.query_params.get(key)
    if _blank(value):
        return None
    try:
        return int(value)
    except ValueError:
        raise VehicleError(f"{key} must be a number.", "invalid")


def query_ints(request, key: str) -> list[int]:
    raw = request.query_params.get(key) or ""
    try:
        return [int(x) for x in raw.split(",") if x.strip()]
    except ValueError:
        raise VehicleError(f"{key} must be numbers.", "invalid")


def page_args(request) -> tuple[int, int]:
    try:
        page = max(1, int(request.query_params.get("page") or 1))
        size = int(request.query_params.get("pageSize") or C.DEFAULT_PAGE_SIZE)
    except ValueError:
        raise VehicleError("page and pageSize must be numbers.", "invalid")
    return page, max(1, min(C.MAX_PAGE_SIZE, size))


def actor(request) -> str:
    from ..auth import get_hr_display_name

    return get_hr_display_name(request) if request is not None else "System"


# ─────────────────────────── branch scope ───────────────────────────


def scope(request) -> int | None:
    """The branch a login is limited to (None = every branch)."""
    return get_branch_scope(request) if request is not None else None


def vehicles_qs(request):
    from ..models import Vehicle

    qs = Vehicle.objects.select_related("category", "branch")
    branch = scope(request)
    return qs.filter(branch_id=branch) if branch is not None else qs


def drivers_qs(request):
    from ..models import VehicleDriver

    qs = VehicleDriver.objects.select_related("employee", "employee__department", "branch").defer("employee__photo_url")
    branch = scope(request)
    return qs.filter(branch_id=branch) if branch is not None else qs


def employees_qs(request):
    from ..models import Employee

    qs = Employee.objects.select_related("department", "designation", "branch").defer("photo_url")
    branch = scope(request)
    return qs.filter(branch_id=branch) if branch is not None else qs


def trips_qs(request):
    from ..models import VehicleTrip

    qs = VehicleTrip.objects.select_related(
        "vehicle", "vehicle__category", "employee", "employee__department", "driver"
    )
    qs = qs.defer("employee__photo_url")
    branch = scope(request)
    return qs.filter(vehicle__branch_id=branch) if branch is not None else qs


def service_qs(request):
    from ..models import VehicleServiceRecord

    qs = VehicleServiceRecord.objects.select_related("vehicle", "vehicle__category")
    branch = scope(request)
    return qs.filter(vehicle__branch_id=branch) if branch is not None else qs


def get_vehicle(request, pk) -> "object":
    v = vehicles_qs(request).filter(pk=pk).first()
    if v is None:
        raise not_found("Vehicle")
    return v


def lock_vehicle(request, pk):
    """The vehicle row locked FOR UPDATE (inside a transaction), within the login's branch scope."""
    from ..models import Vehicle

    qs = Vehicle.objects.select_for_update().filter(pk=pk)
    branch = scope(request)
    if branch is not None:
        qs = qs.filter(branch_id=branch)
    v = qs.first()
    if v is None:
        raise not_found("Vehicle")
    return v


def require_company_wide(request, what: str = "These settings") -> None:
    if scope(request) is not None:
        raise VehicleError(f"{what} are company-wide: a login for one unit cannot change them.", "branch_scope", 403)


# ─────────────────────────── trips: the time rules ───────────────────────────


def trip_is_open(t) -> bool:
    """Not returned and not cancelled."""
    return t.status not in ("returned", "cancelled") and t.actual_return_at is None


def trip_status(t, at: datetime, grace_minutes: int) -> str:
    """scheduled | active | overdue | returned | cancelled, from the time."""
    if t.status == "cancelled":
        return "cancelled"
    if t.status == "returned" or t.actual_return_at is not None:
        return "returned"
    if t.start_at > at:
        return "scheduled"
    if at > t.expected_return_at + timedelta(minutes=grace_minutes or 0):
        return "overdue"
    return "active"


def overdue_minutes(t, at: datetime, grace_minutes: int) -> int:
    """Minutes past the expected return of an overdue trip (0 when it is not overdue)."""
    if trip_status(t, at, grace_minutes) != "overdue":
        return 0
    return int((at - t.expected_return_at).total_seconds() // 60)


def blocked_until(t, at: datetime) -> datetime | None:
    """The end of the window a trip keeps its vehicle (and its employee) busy, for a new booking. A cancelled trip blocks
    nothing (returns its start). A returned trip frees the vehicle from its actual return. An open trip blocks until its
    expected return - except one that is out and past its expected return: the vehicle is not back, so it stays blocked
    until it is marked returned (None = no end)."""
    if t.status == "cancelled":
        return t.start_at
    if t.actual_return_at is not None:
        return t.actual_return_at
    if t.start_at <= at and t.expected_return_at <= at:
        return None
    return t.expected_return_at


def conflict_in(trips, start: datetime, end: datetime, at: datetime, exclude_id=None):
    """The first trip of `trips` whose busy window overlaps [start, end), or None."""
    for t in sorted(trips, key=lambda x: (x.start_at, x.pk or 0)):
        if exclude_id is not None and t.pk == exclude_id:
            continue
        if t.status == "cancelled" or t.start_at >= end:
            continue
        until = blocked_until(t, at)
        if until is None or until > start:
            return t
    return None


def candidate_trips_q(start: datetime) -> Q:
    """Trips that may still block a window starting at `start` (a DB pre-filter for conflict_in)."""
    return ~Q(status="cancelled") & (Q(actual_return_at__isnull=True) | Q(actual_return_at__gt=start))


def status_q(status: str, at: datetime, grace_minutes: int) -> Q:
    """The query for one computed trip status (or "open" = scheduled + active + overdue)."""
    open_q = Q(actual_return_at__isnull=True) & ~Q(status__in=("returned", "cancelled"))
    late = at - timedelta(minutes=grace_minutes or 0)
    if status == "open":
        return open_q
    if status == "scheduled":
        return open_q & Q(start_at__gt=at)
    if status == "active":
        return open_q & Q(start_at__lte=at, expected_return_at__gte=late)
    if status == "overdue":
        return open_q & Q(start_at__lte=at, expected_return_at__lt=late)
    if status == "returned":
        return Q(status="returned") | (Q(actual_return_at__isnull=False) & ~Q(status="cancelled"))
    if status == "cancelled":
        return Q(status="cancelled")
    raise VehicleError(f"Unknown trip status '{status}'.", "invalid")


# ─────────────────────────── the fleet as it is now ───────────────────────────


@dataclass
class Snapshot:
    """What the cards and rows need about a set of vehicles, read in a few queries."""

    at: datetime
    grace: int
    permanent: dict = field(default_factory=dict)  # vehicle id -> current VehiclePermanentAssignment
    open_trips: dict = field(default_factory=dict)  # vehicle id -> [open trips by start]
    open_service: dict = field(default_factory=dict)  # vehicle id -> [open service records]

    def current_trip(self, vehicle_id):
        started = [t for t in self.open_trips.get(vehicle_id, ()) if t.start_at <= self.at]
        return started[0] if started else None

    def next_trip(self, vehicle_id):
        coming = [t for t in self.open_trips.get(vehicle_id, ()) if t.start_at > self.at]
        return coming[0] if coming else None


def snapshot(vehicle_ids, at: datetime | None = None, grace: int | None = None) -> Snapshot:
    from ..models import VehiclePermanentAssignment, VehicleServiceRecord, VehicleSettings, VehicleTrip

    at = at or now()
    if grace is None:
        grace = VehicleSettings.read().overdue_grace_minutes
    snap = Snapshot(at=at, grace=grace)
    ids = list(vehicle_ids)
    if not ids:
        return snap
    for a in (
        VehiclePermanentAssignment.objects.filter(vehicle_id__in=ids, to_date__isnull=True)
        .select_related("employee", "employee__department", "driver")
        .defer("employee__photo_url")
    ):
        snap.permanent[a.vehicle_id] = a
    trips = (
        VehicleTrip.objects.filter(vehicle_id__in=ids, actual_return_at__isnull=True)
        .exclude(status__in=("returned", "cancelled"))
        .select_related("employee", "employee__department", "driver")
        .defer("employee__photo_url")
        .order_by("start_at", "id")
    )
    for t in trips:
        snap.open_trips.setdefault(t.vehicle_id, []).append(t)
    for r in VehicleServiceRecord.objects.filter(vehicle_id__in=ids, status="open").order_by("start_date", "id"):
        snap.open_service.setdefault(r.vehicle_id, []).append(r)
    return snap


def availability(v, snap: Snapshot) -> str:
    """available | in_use | overdue | permanent | service | inactive | retired."""
    if v.status == "retired":
        return "retired"
    if v.status == "inactive":
        return "inactive"
    if v.status in C.OUT_OF_SERVICE:
        return "service"
    current = snap.current_trip(v.pk)
    if current is not None:
        return "overdue" if trip_status(current, snap.at, snap.grace) == "overdue" else "in_use"
    if v.pk in snap.permanent:
        return "permanent"
    return "available"


def unavailable_reason(v) -> tuple[str, str] | None:
    """(code, text) why a vehicle cannot be given out at all, from its status; None when its status allows it (its
    permanent holder is decided by the caller, with Settings)."""
    if v.status == "retired":
        return "retired", "The vehicle is retired."
    if v.status == "inactive":
        return "inactive", "The vehicle is inactive."
    if v.status == "under_service":
        return "under_service", "The vehicle is under service."
    if v.status == "under_maintenance":
        return "under_maintenance", "The vehicle is under maintenance."
    return None


# ─────────────────────────── alerts ───────────────────────────


def days_left(due: date | None, on: date) -> int | None:
    return (due - on).days if due else None


def _when(days: int) -> str:
    if days < 0:
        return f"{-days} day{'s' if days != -1 else ''} ago"
    if days == 0:
        return "today"
    return f"in {days} day{'s' if days != 1 else ''}"


def document_alerts(v, on: date, alert_days: int) -> list[dict]:
    """The documents of `v` that have expired or expire within `alert_days`."""
    out = []
    for kind, attr, label in C.DOCUMENTS:
        due = getattr(v, attr)
        left = days_left(due, on)
        if left is None or left > alert_days:
            continue
        verb = "expired" if left < 0 else "expires"
        out.append(
            {
                "kind": kind,
                "label": f"{label} {verb} {_when(left)}",
                "documentLabel": label,
                "dueDate": due.isoformat(),
                "daysLeft": left,
                "severity": "expired" if left < 0 else "due",
            }
        )
    return out


def service_due(v, on: date) -> dict:
    """{byDate: {dueOn, daysLeft} | None, byKm: {dueAtKm, kmLeft} | None} from the category's intervals and the last
    service (date / odometer) of the vehicle."""
    cat = v.category
    by_date = by_km = None
    if cat is not None and cat.service_interval_days and v.last_service_on:
        due = v.last_service_on + timedelta(days=cat.service_interval_days)
        by_date = {"dueOn": due.isoformat(), "daysLeft": (due - on).days}
    if cat is not None and cat.service_interval_km and v.last_service_odometer is not None:
        due_km = v.last_service_odometer + cat.service_interval_km
        by_km = {
            "dueAtKm": due_km,
            "kmLeft": (due_km - v.current_odometer) if v.current_odometer is not None else None,
        }
    return {"byDate": by_date, "byKm": by_km}


def service_alerts(v, on: date, alert_days: int, alert_km: int, has_open_service: bool) -> list[dict]:
    if has_open_service or v.status in C.OFF_FLEET:
        return []
    due = service_due(v, on)
    out = []
    if due["byDate"] and due["byDate"]["daysLeft"] <= alert_days:
        left = due["byDate"]["daysLeft"]
        out.append(
            {
                "kind": "service_date",
                "label": f"Service {'was due' if left < 0 else 'due'} {_when(left)}",
                "dueDate": due["byDate"]["dueOn"],
                "daysLeft": left,
                "dueKm": None,
                "kmLeft": None,
                "severity": "expired" if left < 0 else "due",
            }
        )
    if due["byKm"] and due["byKm"]["kmLeft"] is not None and due["byKm"]["kmLeft"] <= alert_km:
        km_left = due["byKm"]["kmLeft"]
        label = f"Service due in {km_left:,} km" if km_left >= 0 else f"Service overdue by {-km_left:,} km"
        out.append(
            {
                "kind": "service_km",
                "label": label,
                "dueDate": None,
                "daysLeft": None,
                "dueKm": due["byKm"]["dueAtKm"],
                "kmLeft": km_left,
                "severity": "expired" if km_left < 0 else "due",
            }
        )
    return out


def licence_status(expiry: date | None, on: date, alert_days: int) -> str:
    """none | valid | expiring | expired."""
    if expiry is None:
        return "none"
    left = (expiry - on).days
    if left < 0:
        return "expired"
    if left <= alert_days:
        return "expiring"
    return "valid"


def licence_alert(d, on: date, alert_days: int) -> dict | None:
    left = days_left(d.licence_expiry, on)
    if left is None or left > alert_days:
        return None
    verb = "expired" if left < 0 else "expires"
    return {
        "kind": "licence",
        "label": f"Driving licence {verb} {_when(left)}",
        "dueDate": d.licence_expiry.isoformat(),
        "daysLeft": left,
        "severity": "expired" if left < 0 else "due",
    }
